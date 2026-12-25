"use strict";
// Preserve the opening and the writer's last qualification or conclusion.
function excerpt(value, limit) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length <= limit) return text;
  const marker = "\n…\n";
  const head = Math.ceil((limit - marker.length) / 2);
  return (text.slice(0, head) + marker + text.slice(head + marker.length - limit)).toWellFormed();
}
module.exports = { excerpt };
