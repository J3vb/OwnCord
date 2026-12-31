/** The coloured letter that stands for a server. */

const ICON_COLORS = [
  "#5865F2",
  "#57F287",
  "#FEE75C",
  "#EB459E",
  "#ED4245",
  "#3BA55D",
  "#FAA61A",
  "#5865F2",
];

export function getIconColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return ICON_COLORS[Math.abs(hash) % ICON_COLORS.length] ?? "#5865f2";
}

export function getIconInitials(name: string): string {
  return name.charAt(0).toUpperCase();
}
