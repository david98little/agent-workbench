// 安静时段判定（北京时间）：18:00–次日 09:00 不推送。
// 规则来源：2026-12-02 用户要求「以后 18 点下班后不要推送消息，整体第二天 9 点推送」。
// 只做判定，不发任何东西；发送方拿 isQuiet() 决定「立即发」还是「转存到 09:00 补发」。
export const QUIET_START_HOUR = 18;
export const QUIET_END_HOUR = 9;

const FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function beijingParts(date = new Date()) {
  const parts = {};
  for (const part of FORMATTER.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  // 个别 ICU 版本午夜给 "24"，折算成 0。
  const hour = Number(parts.hour) % 24;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: Number(parts.minute),
  };
}

export function isQuiet(date = new Date()) {
  const { hour } = beijingParts(date);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

export function quietLabel() {
  return `${String(QUIET_START_HOUR).padStart(2, "0")}:00–次日 ${String(QUIET_END_HOUR).padStart(2, "0")}:00`;
}
