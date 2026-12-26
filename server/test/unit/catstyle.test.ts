import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assignStyles, CATEGORY_ICONS, CATEGORY_PALETTE, iconFor } from "../../src/model/catstyle.js";

describe("category colours and icons", () => {
  it("picks icons by whole words", () => {
    expect(iconFor("מענקים שונים")).toBe("wallet");
    expect(iconFor("ביט")).toBe("send");
    expect(iconFor("העברה בין חשבונות")).toBe("arrow-left-right");
    expect(iconFor("דלק, חשמל וגז")).toBe("fuel");
    expect(iconFor("פנאי, בידור וספורט")).toBe("ticket");
    expect(iconFor("ספורט ימי")).toBe("dumbbell");
    expect(iconFor("עיצוב הבית")).toBe("sofa");
    expect(iconFor("מזון וצריכה")).toBe("shopping-cart");
    expect(iconFor("קטגוריה חדשה לגמרי")).toBe(iconFor("קטגוריה חדשה לגמרי"));
  });
  it("every icon the server can name is in the page's icon file", () => {
    const s = readFileSync(new URL("../../assets/cat-icons.js", import.meta.url), "utf8");
    const page = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)) as Record<string, string>;
    for (const n of CATEGORY_ICONS) expect(page[n], n).toBeTruthy();
  });
  it("keeps stored colours, spreads new ones, and leaves out warning colours", () => {
    const first = assignStyles(["א", "ב", "ג"], {}).styles;
    expect(new Set(Object.values(first).map((x) => x.color)).size).toBe(3);
    const again = assignStyles(["ד", "ג", "ב", "א"], first);
    expect(again.added).toEqual(["ד"]);
    expect(again.styles["א"]).toEqual(first["א"]);
    for (const c of CATEGORY_PALETTE) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      expect(r > 180 && g > 60 && b < 80, `${c} looks like a warning colour`).toBe(false);
      // White icon on the colour: at least 3:1 contrast.
      const lum = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      const L = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2];
      expect(1.05 / (L + 0.05), c).toBeGreaterThanOrEqual(3);
    }
  });
});
