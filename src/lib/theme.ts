import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";

/** Built around the Redstone mark's reds (#EF2B2D, #C41E22, #A3181C, #6B1215). */
const redstone: BrandVariants = {
  10: "#070101",
  20: "#250707",
  30: "#3e0a0b",
  40: "#530c0e",
  50: "#6b1215",
  60: "#831518",
  70: "#a3181c",
  80: "#c41e22",
  90: "#d9282b",
  100: "#ef2b2d",
  110: "#f5554f",
  120: "#f97a70",
  130: "#fc9c92",
  140: "#febcb3",
  150: "#ffd9d3",
  160: "#fff0ed",
};

const mono = '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace';

export const lightTheme: Theme = {
  ...createLightTheme(redstone),
  fontFamilyMonospace: mono,
};

const dark = createDarkTheme(redstone);
export const darkTheme: Theme = {
  ...dark,
  fontFamilyMonospace: mono,
  colorBrandForeground1: redstone[110],
  colorBrandForeground2: redstone[120],
  colorBrandForegroundLink: redstone[120],
  colorBrandForegroundLinkHover: redstone[130],
  colorNeutralBackground1: "#1c1c1c",
  colorNeutralBackground2: "#232323",
  colorNeutralBackground3: "#171717",
};
