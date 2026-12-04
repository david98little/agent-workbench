// 可点击的桌面通知通道（Windows）。
// 主路：Windows 真 toast；卡片带会话链接时，点通知直接打开对应会话（Claude 桌面端 claude://resume）。
// 兜底：toast 发不出（没有图形会话 / PowerShell 失败）时，用飞书机器人给本人发一条文字。
//   "channels": { "notify": { "key": "…", "user": "ou_xxx" } } in config.json
//   "channels": { "notify": { "name": "桌面通知（可点击）" } } in rules.json
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

type Card = {
  id: number;
  version: number;
  ref: string | null;
  kind: "ask" | "notice";
  title: string;
  text: string;
  rule?: string;
  link: string | null;
  options?: string[];
};
type Context = {
  hub: {
    nextCard(ms: number): Promise<{ card: Card | null }>;
    delivered(id: number, version: number, result: string): Promise<unknown>;
    failed(id: number, version: number, reason: string): Promise<unknown>;
  };
  options: Record<string, unknown>;
  log: (line: string) => void;
  signal: AbortSignal;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const oneLine = (text: string, length: number) =>
  [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, length).join("");

// 安静时段（北京时间 18:00–次日 09:00）：不取卡片、不发通知；卡片留在中台，09:00 恢复后统一送达。
// 来源：2026-12-02 用户「18 点下班后不要推送消息，整体第二天 9 点推送」。
const QUIET_START = 18;
const QUIET_END = 9;
function quietNow() {
  try {
    const hour =
      Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", hour12: false }).format(new Date())) % 24;
    return hour >= QUIET_START || hour < QUIET_END;
  } catch {
    return false;
  }
}

const LARK_ENTRY =
  process.env.LARK_CLI_ENTRY ??
  path.join(process.env.APPDATA ?? "", "npm", "node_modules", "@larksuite", "cli", "scripts", "run.js");

const APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

function hasDesktop() {
  const script =
    "$session=(Get-Process -Id $PID).SessionId; [string][bool](@(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }).Count)";
  try {
    return execFileSync("powershell", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    }).trim() === "True";
  } catch {
    return false;
  }
}

function ruleCwd(rule?: string) {
  if (!rule) return "";
  try {
    const file = path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".agent-autoloop", "rules.json");
    const rules = JSON.parse(readFileSync(file, "utf8"));
    const match = (rules.rules ?? []).find((item: { name?: string; cwd?: string }) => item.name === rule);
    return typeof match?.cwd === "string" ? match.cwd : "";
  } catch {
    return "";
  }
}

function toastLink(card: Card) {
  const cwd = ruleCwd(card.rule);
  const match = card.link ? String(card.link).match(/session=([0-9a-fA-F-]+)/) : null;
  const parts = match
    ? [`session=${encodeURIComponent(match[1])}`, `cwd=${encodeURIComponent(cwd)}`]
    : [`card=${card.id}`, `cwd=${encodeURIComponent(cwd)}`];
  return `agent-autoloop://open?${parts.join("&")}`;
}

function toastXml(card: Card) {
  const lines = [oneLine(card.text, 160) || "有件事等你处理"];
  const hasSession = Boolean(card.link && /session=([0-9a-fA-F-]+)/.test(String(card.link)));
  lines.push(hasSession ? "点这条通知打开该会话的终端" : "点这条通知打开台账状态");
  const open = ` activationType="protocol" launch="${escapeXml(toastLink(card))}"`;
  return (
    `<toast duration="long"${open}>` +
    `<visual><binding template="ToastGeneric">` +
    `<text>${escapeXml(oneLine(card.title, 80))}</text>` +
    lines.map((line) => `<text>${escapeXml(line)}</text>`).join("") +
    (card.rule ? `<text>来源：${escapeXml(card.rule)}</text>` : "") +
    `</binding></visual></toast>`
  );
}

function showToast(card: Card) {
  const payload = Buffer.from(JSON.stringify({ xml: toastXml(card), appId: APP_ID })).toString("base64");
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    `$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json`,
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime] | Out-Null",
    "$doc = New-Object Windows.Data.Xml.Dom.XmlDocument",
    "$doc.LoadXml($payload.xml)",
    "$toast = New-Object Windows.UI.Notifications.ToastNotification $doc",
    "$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($payload.appId)",
    "$notifier.Show($toast)",
  ].join("; ");
  return new Promise<void>((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { timeout: 30000, windowsHide: true },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function sendFeishu(card: Card, owner: string) {
  if (!owner) return Promise.reject(new Error("config.json 没写 user，飞书兜底发不出去"));
  const options = Array.isArray(card.options)
    ? card.options.map((option, index) => `${index + 1}. ${option}`).join("\n")
    : "";
  const text = [
    `${card.kind === "ask" ? "【Agent 等你】" : "【Agent 通知】"}${card.title}`,
    oneLine(card.text, 300),
    options,
    card.kind === "ask" ? `回复「${card.id} 序号」，如 ${card.id} 1` : "",
    "查看全部：agent-autoloop status",
  ].filter(Boolean).join("\n");
  const args = ["im", "+messages-send", "--user-id", owner, "--as", "bot", "--text", text, "--format", "json"];
  const [program, argv] = existsSync(LARK_ENTRY)
    ? [process.execPath, [LARK_ENTRY, ...args]]
    : ["lark-cli", args];
  return new Promise<void>((resolve, reject) => {
    execFile(
      program,
      argv as string[],
      { timeout: 60000, windowsHide: true, shell: program === "lark-cli" },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          const reply = JSON.parse(String(stdout));
          if (reply && reply.ok === false) return reject(new Error(JSON.stringify(reply.error ?? reply).slice(0, 300)));
        } catch {
          // 不是 JSON 也算发过了
        }
        resolve();
      },
    );
  });
}

export default async function notify({ hub, options, log, signal }: Context) {
  const owner = typeof options.user === "string" ? options.user : "";
  const desktop = hasDesktop();
  if (!desktop) log("没有图形会话：通知走飞书兜底");
  let quietLogged = false;
  while (!signal.aborted) {
    // 安静时段不取卡片：不取就不会标记已送达，卡片原样留在中台，09:00 一起发。
    if (quietNow()) {
      if (!quietLogged) {
        log("安静时段 18:00–次日 09:00：通知攒着，09:00 统一送达");
        quietLogged = true;
      }
      await sleep(60_000);
      continue;
    }
    quietLogged = false;
    let card: Card | null = null;
    try {
      ({ card } = await hub.nextCard(50));
    } catch (error) {
      log(`连不上中台：${error}`);
      await sleep(10_000);
      continue;
    }
    if (!card) continue;
    // 通知发过就完了：同一张卡片的更新不再打扰。
    if (card.ref) {
      await hub.delivered(card.id, card.version, card.ref);
      continue;
    }
    let toastError: unknown = null;
    try {
      if (!desktop) throw new Error("no desktop session");
      await showToast(card);
    } catch (error) {
      toastError = error;
      log(`toast 没发出（${error}）：${card.kind === "ask" ? "仍发飞书" : "走飞书兜底"}`);
    }

    // 飞书单入口：所有卡片都镜像到飞书；toast 只做桌面提醒。
    let feishuSent = false;
    try {
      await sendFeishu(card, owner);
      feishuSent = true;
    } catch (error) {
      log(`卡片 ${card.id} 飞书发送失败：${error}`);
    }

    if (feishuSent || !toastError) {
      await hub.delivered(card.id, card.version, feishuSent ? `feishu-${card.id}` : `shown-${card.id}`);
    } else {
      log(`卡片 ${card.id} 两种方式都没发出去`);
      await hub.failed(card.id, card.version, String(toastError)).catch(() => {});
    }
  }
}
