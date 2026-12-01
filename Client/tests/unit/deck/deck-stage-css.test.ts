// jsdom applies no stylesheets, so the Deck call view's rules are pinned from
// the Lightning CSS parse of deck-stage.css (tests/helpers/deck-css.ts). The
// shared fragment policy is in deck-fragment-policy.test.ts.
import { describe, expect, it } from "vitest";
import { sheetRules, unscopedSelectors } from "../../helpers/deckSheet";
import { sheetValues } from "../../helpers/sheetValues";
import { PHONE_LAYOUT_QUERY } from "../../../src/lib/ui/phoneLayout";
import { DECK_DOCK_SPACE, DECK_STRIP_SPACE } from "../../../src/features/voice/videoGrid/deckSpace";

const rules = () => sheetRules("app/deck-stage.css");
const { valueOf, parsed, declarations } = sheetValues(rules);

const ROOT = "html.layout-deck .video-grid--deck";
const STRIP = `${ROOT} > .video-grid__strip`;
const NARROW = "@container (max-width: 560px)";

describe("deck-stage.css: the call view's room", () => {
  it("pads the root by the room the strip and (with the call bar) the dock take, so an audio-only call's cards clear both", () => {
    expect(valueOf(ROOT, "padding-top")).toBe(parsed("padding-top", `${DECK_STRIP_SPACE}px`));
    expect(declarations(ROOT, "padding-bottom")).toEqual([]);
    expect(valueOf(`${ROOT}.video-grid--call`, "padding-bottom")).toBe(
      parsed("padding-bottom", `${DECK_DOCK_SPACE}px`),
    );
  });
});

describe("deck-stage.css: the status strip", () => {
  it("runs along the top of the call, 30 px tall, in place of the corner View bar", () => {
    expect(valueOf(STRIP, "top")).toBe(parsed("top", "8px"));
    expect(valueOf(STRIP, "bottom")).toBe(parsed("bottom", "auto"));
    expect(valueOf(STRIP, "left")).toBe(parsed("left", "12px"));
    expect(valueOf(STRIP, "right")).toBe(parsed("right", "12px"));
    expect(valueOf(STRIP, "height")).toBe(parsed("height", "30px"));
  });

  it("cuts the LIVE text short with an ellipsis, and shows the line only while it is not hidden", () => {
    const text = `${ROOT} .video-grid__live-text`;
    expect(valueOf(text, "text-overflow")).toBe(parsed("text-overflow", "ellipsis"));
    expect(valueOf(text, "white-space")).toBe(parsed("white-space", "nowrap"));
    expect(valueOf(`${ROOT} .video-grid__live:not([hidden])`, "display")).toBe(
      parsed("display", "flex"),
    );
  });

  it("marks the checked layout with an inset accent edge and a fill: two cues", () => {
    const checked = `${ROOT} .video-grid__layout [role="radio"][aria-checked="true"]`;
    expect(valueOf(checked, "box-shadow")).toBe(
      parsed("box-shadow", "inset 0 -2px 0 var(--accent)"),
    );
    expect(valueOf(checked, "background")).toBe(parsed("background", "var(--bg-active)"));
  });

  it("keeps a hidden Chat hidden: the strip buttons' display skips [hidden]", () => {
    const shown = `${ROOT} .video-grid__strip-btn:not([hidden])`;
    expect(valueOf(shown, "display")).toBe(parsed("display", "inline-flex"));
    expect(declarations(`${ROOT} .video-grid__strip-btn`, "display")).toEqual([]);
  });

  it("drops Pop out call's label under 560 px, keeping its icon", () => {
    expect(valueOf(`${ROOT} .video-grid__strip-label`, "display", NARROW)).toBe(
      parsed("display", "none"),
    );
  });

  it("in the phone query, shows the strip again and hides the dock's own View and Chat", () => {
    expect(valueOf(STRIP, "display", PHONE_LAYOUT_QUERY)).toBe(parsed("display", "flex"));
    for (const btn of ["chat", "views"]) {
      expect(
        valueOf(
          `${ROOT} .video-grid__controls .video-fs-btn--${btn}`,
          "display",
          PHONE_LAYOUT_QUERY,
        ),
      ).toBe(parsed("display", "none"));
    }
  });

  it("puts every coarse-pointer rule in the phone query", () => {
    const coarse = rules().filter((r) => (r.media ?? "").includes("pointer: coarse"));
    expect(coarse.length).toBeGreaterThan(0);
    for (const r of coarse) expect(r.media).toBe(PHONE_LAYOUT_QUERY);
  });
});

describe("deck-stage.css: the dock", () => {
  const DOCK = `${ROOT} .deck-dock`;
  const BUTTON = `${DOCK} > button`;
  const LEAVE = `${DOCK} > .video-fs-btn--leave`;
  const DOCK_NARROW = "@container (width < 640px)";
  const TALK = `${DOCK} > .talk-btn--call`;
  const ROUTE = `${DOCK} > .route-btn`;

  /** [ids, classes and attributes, elements] of a selector with no :not() or
   *  pseudo-element, to compare which of two rules wins. */
  const specificity = (selector: string): number[] => [
    (selector.match(/#/g) ?? []).length,
    (selector.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length,
    (selector.match(/(?:^|[\s>+~])[a-z]+/g) ?? []).length,
  ];
  const beats = (a: string, b: string): boolean => {
    const [x, y] = [specificity(a), specificity(b)];
    const i = x.findIndex((n, k) => n !== y[k]);
    return i !== -1 && x[i]! > y[i]!;
  };

  it("spans the call 60 px tall, 8 px off the bottom, inside the 68 px the tiles leave", () => {
    expect(valueOf(DOCK, "left")).toBe(parsed("left", "12px"));
    expect(valueOf(DOCK, "right")).toBe(parsed("right", "12px"));
    expect(valueOf(DOCK, "bottom")).toBe(parsed("bottom", "8px"));
    expect(valueOf(DOCK, "height")).toBe(parsed("height", "60px"));
    expect(8 + 60).toBe(DECK_DOCK_SPACE);
    expect(valueOf(DOCK, "transform")).toBe(parsed("transform", "none"));
  });

  it("draws squared 62 x 46 buttons with the icon above the label, and Leave 74 wide", () => {
    expect(valueOf(BUTTON, "width")).toBe(parsed("width", "62px"));
    expect(valueOf(BUTTON, "height")).toBe(parsed("height", "46px"));
    expect(valueOf(BUTTON, "border-radius")).toBe(parsed("border-radius", "var(--radius-sm)"));
    expect(valueOf(`${BUTTON} > svg`, "order")).toBe(parsed("order", "-1"));
    expect(valueOf(LEAVE, "width")).toBe(parsed("width", "74px"));
    expect(valueOf(LEAVE, "background")).toBe(parsed("background", "var(--danger-fill)"));
  });

  it("marks a pressed control with an inset accent edge and a fill", () => {
    const pressed = `${BUTTON}[aria-pressed="true"]`;
    expect(valueOf(pressed, "box-shadow")).toBe(
      parsed("box-shadow", "inset 0 -2px 0 var(--accent)"),
    );
    expect(valueOf(pressed, "background")).toBe(parsed("background", "var(--bg-active)"));
  });

  it("keeps the camera arrow 24 px wide and the Android extras 46 px square, unlabelled", () => {
    expect(valueOf(`${DOCK} > .video-fs-btn--device`, "width")).toBe(parsed("width", "24px"));
    for (const extra of [".talk-btn--call", ".route-btn"]) {
      expect(valueOf(`${DOCK} > ${extra}`, "width")).toBe(parsed("width", "46px"));
    }
  });

  it("under 640 px drops the labels and the room line, with 40 x 40 buttons", () => {
    for (const part of [".deck-btn-label", ".deck-dock-line"]) {
      expect(valueOf(`${ROOT} ${part}`, "display", DOCK_NARROW)).toBe(parsed("display", "none"));
    }
    expect(valueOf(BUTTON, "width", DOCK_NARROW)).toBe(parsed("width", "40px"));
    expect(valueOf(BUTTON, "height", DOCK_NARROW)).toBe(parsed("height", "40px"));
    expect(valueOf(LEAVE, "width", DOCK_NARROW)).toBe(parsed("width", "40px"));
  });

  it("under 640 px squares the Android extras to 40 x 40 too, over their 46 px width", () => {
    for (const extra of [TALK, ROUTE]) {
      expect(valueOf(extra, "width", DOCK_NARROW)).toBe(parsed("width", "40px"));
      expect(valueOf(extra, "height", DOCK_NARROW)).toBe(parsed("height", "40px"));
    }
  });

  it("keeps the controls on one row: no wrap, as wide as the call", () => {
    expect(valueOf(DOCK, "flex-wrap")).toBe(parsed("flex-wrap", "nowrap"));
    expect(valueOf(DOCK, "width")).toBe(parsed("width", "auto"));
    expect(valueOf(DOCK, "max-width")).toBe(parsed("max-width", "none"));
  });

  it("squares the hold-to-talk button: no call bar height, padding or first place, an 18 px icon and no visible label", () => {
    expect(valueOf(TALK, "min-height")).toBe(parsed("min-height", "0"));
    expect(valueOf(TALK, "padding")).toBe(parsed("padding", "0"));
    expect(valueOf(TALK, "order")).toBe(parsed("order", "0"));
    expect(valueOf(`${TALK} > svg`, "width")).toBe(parsed("width", "18px"));
    expect(valueOf(`${TALK} > svg`, "height")).toBe(parsed("height", "18px"));
    expect(valueOf(`${DOCK} .talk-btn__label`, "display")).toBe(parsed("display", "none"));
  });

  it("keeps talking green and an open route lit, over the dock's button and pressed rules", () => {
    const talking = `${DOCK} > .talk-btn.talking`;
    const open = `${ROUTE}[aria-expanded="true"]`;
    expect(valueOf(talking, "background")).toBe(parsed("background", "var(--success-fill)"));
    expect(valueOf(talking, "color")).toBe(parsed("color", "var(--on-fill)"));
    expect(valueOf(open, "background")).toBe(parsed("background", "var(--accent)"));
    expect(valueOf(open, "color")).toBe(parsed("color", "var(--on-accent)"));
    for (const lit of [talking, open]) {
      expect(beats(lit, BUTTON), lit).toBe(true);
      expect(beats(lit, `${BUTTON}[aria-pressed="true"]`), lit).toBe(true);
    }
  });

  it("while a phone call holds the call, puts the note in the room line's place, before Leave", () => {
    const note = `${DOCK} > .video-fs-paused`;
    expect(valueOf(`${DOCK}.video-fs-calls--paused > .deck-dock-line`, "display")).toBe(
      parsed("display", "none"),
    );
    expect(valueOf(note, "order")).toBe(parsed("order", "0"));
    expect(valueOf(note, "flex")).toBe(parsed("flex", "1 1 0"));
    expect(valueOf(note, "min-width")).toBe(parsed("min-width", "0"));
    expect(valueOf(LEAVE, "order")).toBe(parsed("order", "1"));
  });
});

describe("deck-stage.css: the stage", () => {
  const STAGE = `${ROOT}.video-grid--stage`;
  const TILE = `${STAGE} > .video-cell:not(:fullscreen, .video-cell--theatre)`;
  const ROW_TILE = `${STAGE} > .video-cell:not(.focused, :fullscreen, .video-cell--theatre)`;

  it("squares the stage and row tiles, leaving full screen and theatre alone", () => {
    expect(valueOf(TILE, "border-radius")).toBe(parsed("border-radius", "var(--radius-sm)"));
  });

  it("makes each row tile, not the stage tile, a size container", () => {
    expect(valueOf(ROW_TILE, "container-type")).toBe(parsed("container-type", "inline-size"));
    expect(declarations(TILE, "container-type")).toEqual([]);
  });

  it("under 160 px, a row tile's nav keeps only its menu", () => {
    const rest = `${STAGE} > .video-cell .video-tile-nav > :not([data-tile-control="menu"])`;
    expect(valueOf(rest, "display", "@container (max-width: 159px)")).toBe(
      parsed("display", "none"),
    );
  });
});

describe("deck-stage.css: the stage plate and toolbar", () => {
  const ON_STAGE = `${ROOT}.video-grid--stage > .video-cell.focused:not(:fullscreen, .video-cell--theatre)`;
  const PLATE = `${ON_STAGE} .video-label`;
  const WINDOWED = `${ROOT} > .video-cell:not(:fullscreen, .video-cell--theatre)`;

  it("lays the plate across the stage tile's foot, 34 px tall, on the strong scrim", () => {
    for (const [prop, value] of [
      ["left", "0"],
      ["right", "0"],
      ["bottom", "0"],
      ["height", "34px"],
      ["max-width", "none"],
      ["background", "var(--scrim-strong)"],
    ] as const) {
      expect(valueOf(PLATE, prop)).toBe(parsed(prop, value));
    }
  });

  it("places today's chip at the plate's end and the watcher badge in it, clear of each other", () => {
    expect(valueOf(`${ON_STAGE} .video-quality`, "margin-left")).toBe(
      parsed("margin-left", "auto"),
    );
    const badge = `${ON_STAGE} > .video-viewers`;
    expect(valueOf(badge, "top")).toBe(parsed("top", "auto"));
    expect(valueOf(badge, "bottom")).toBe(parsed("bottom", "5px"));
    const roomy = `${ROOT}.video-grid--stage > .video-cell--has-viewers.focused:not(:fullscreen, .video-cell--theatre) .video-label`;
    expect(valueOf(roomy, "padding-right")).toBe(parsed("padding-right", "72px"));
  });

  it("keeps the toolbar at the top right and the volume above the plate", () => {
    expect(valueOf(`${ON_STAGE} .video-tile-nav`, "top")).toBe(parsed("top", "8px"));
    expect(valueOf(`${ON_STAGE} .video-tile-overlay`, "bottom")).toBe(parsed("bottom", "42px"));
  });

  it("lifts a camera's mute badge above the 34 px plate with the volume, clear of it", () => {
    const audio = `${ON_STAGE} > .video-cell__audio`;
    expect(valueOf(audio, "bottom")).toBe(parsed("bottom", "42px"));
    expect(42).toBeGreaterThan(34);
  });

  it("widens a toolbar button that carries a label, outside full screen and theatre", () => {
    const labelled = `${WINDOWED} .video-tile-btn:has(:scope > .deck-btn-label)`;
    expect(valueOf(labelled, "padding")).toBe(parsed("padding", "0 8px"));
    expect(
      declarations(`${ROOT} .video-tile-btn:has(:scope > .deck-btn-label)`, "padding"),
    ).toEqual([]);
  });

  it("styles the game only outside full screen and theatre", () => {
    expect(valueOf(`${WINDOWED} .deck-plate-game`, "text-overflow")).toBe(
      parsed("text-overflow", "ellipsis"),
    );
    expect(declarations(`${ROOT} .deck-plate-game`, "text-overflow")).toEqual([]);
  });

  it("in full screen and theatre hides the game and the Pop out label", () => {
    const enlarged = `${ROOT} > .video-cell:is(:fullscreen, .video-cell--theatre) :is(.deck-plate-game, .video-tile-btn > .deck-btn-label)`;
    expect(valueOf(enlarged, "display")).toBe(parsed("display", "none"));
  });
});

describe("deck-stage.css: the tile parts", () => {
  const ROW_TILE = `${ROOT}.video-grid--stage > .video-cell:not(.focused, :fullscreen, .video-cell--theatre)`;
  const WINDOWED = `${ROOT} > .video-cell:not(:fullscreen, .video-cell--theatre)`;

  it("gives each row tile a 20 px name plate along its foot", () => {
    const plate = `${ROW_TILE} .video-label`;
    expect(valueOf(plate, "height")).toBe(parsed("height", "20px"));
    expect(valueOf(plate, "left")).toBe(parsed("left", "6px"));
    expect(valueOf(plate, "right")).toBe(parsed("right", "6px"));
    expect(valueOf(plate, "background")).toBe(parsed("background", "var(--scrim-strong)"));
  });

  it("draws '...' at 24 x 24 and CAM at the top left, out of the pointer's way", () => {
    const menu = `${WINDOWED} .video-tile-nav > [data-tile-control="menu"]`;
    expect(valueOf(menu, "width")).toBe(parsed("width", "24px"));
    expect(valueOf(menu, "min-height")).toBe(parsed("min-height", "24px"));
    const cam = `${WINDOWED} > .deck-tile-cam`;
    expect(valueOf(cam, "top")).toBe(parsed("top", "6px"));
    expect(valueOf(cam, "left")).toBe(parsed("left", "6px"));
    expect(valueOf(cam, "pointer-events")).toBe(parsed("pointer-events", "none"));
  });

  it("shows the tile nav where there is no hover", () => {
    expect(valueOf(`${WINDOWED} .video-tile-nav`, "opacity", "(hover: none)")).toBe(
      parsed("opacity", "1"),
    );
  });

  it("hides '...' and CAM in a full-screen or theatre tile", () => {
    const hidden = `${ROOT} > .video-cell:is(:fullscreen, .video-cell--theatre) :is([data-tile-control="menu"], .deck-tile-cam)`;
    expect(valueOf(hidden, "display")).toBe(parsed("display", "none"));
  });
});

describe("deck-stage.css: Grid", () => {
  const GRID_TILE = `${ROOT}:not(.video-grid--stage) > .video-cell:not(:fullscreen, .video-cell--theatre)`;
  const PEOPLE = `${ROOT} > :is(.video-people-strip, .video-grid__cards) > .video-cell--avatar`;
  const TILE_SUBJECT =
    /> \.video-cell(?![\w-])|\.deck-tile-cam|\[data-tile-control|\.deck-plate-game|\.video-tile-|\.video-quality|\.video-viewers|\.video-cell__audio/;
  const GUARD = /\.video-cell(\.[\w-]+)*:not\([^)]*:fullscreen[^)]*\.video-cell--theatre[^)]*\)/;
  const ENLARGED = "> .video-cell:is(:fullscreen, .video-cell--theatre)";
  const TILE_PARTS =
    /^:is\((\.deck-plate-game|\.video-tile-btn > \.deck-btn-label|\[data-tile-control="menu"\]|\.deck-tile-cam)(, (\.deck-plate-game|\.video-tile-btn > \.deck-btn-label|\[data-tile-control="menu"\]|\.deck-tile-cam))*\)$/;

  it("squares the packed tiles and gives each the row's name plate, outside full screen and theatre", () => {
    expect(valueOf(GRID_TILE, "border-radius")).toBe(parsed("border-radius", "var(--radius-sm)"));
    const plate = `${GRID_TILE} .video-label`;
    expect(valueOf(plate, "height")).toBe(parsed("height", "20px"));
    expect(valueOf(plate, "left")).toBe(parsed("left", "6px"));
    expect(valueOf(plate, "right")).toBe(parsed("right", "6px"));
    expect(valueOf(plate, "background")).toBe(parsed("background", "var(--scrim-strong)"));
    expect(valueOf(`${GRID_TILE} .video-username`, "background")).toBe(
      parsed("background", "none"),
    );
  });

  it("draws the people strip on the call's ground and its tiles and the cards squared and bordered", () => {
    expect(valueOf(`${ROOT} > .video-people-strip`, "background")).toBe(
      parsed("background", "none"),
    );
    expect(valueOf(PEOPLE, "border")).toBe(parsed("border", "1px solid var(--border)"));
    expect(valueOf(PEOPLE, "border-radius")).toBe(parsed("border-radius", "var(--radius-sm)"));
    expect(declarations(`${ROOT} > .video-people-strip`, "padding")).toEqual([]);
    expect(declarations(`${ROOT} > .video-grid__cards`, "overflow-y")).toEqual([]);
  });

  it("scopes every rule to Command Deck", () => {
    expect(unscopedSelectors(rules())).toEqual([]);
  });

  it("matches no full-screen or theatre tile, apart from the rules that only hide Deck tile parts there", () => {
    const loose: string[] = [];
    for (const rule of rules()) {
      for (const selector of rule.selectors) {
        if (!TILE_SUBJECT.test(selector)) continue;
        const enlarged = selector.indexOf(ENLARGED);
        if (enlarged >= 0) {
          expect(selector.startsWith(`${ROOT} ${ENLARGED} `)).toBe(true);
          expect(selector.slice(`${ROOT} ${ENLARGED} `.length)).toMatch(TILE_PARTS);
          expect(rule.declarations.map((d) => d.property)).toEqual(["display"]);
          expect(JSON.stringify(rule.declarations[0]!.value)).toBe(parsed("display", "none"));
          continue;
        }
        // A row tile is a size container only outside full screen and theatre.
        if (rule.media === "@container (max-width: 159px)") continue;
        if (!GUARD.test(selector)) loose.push(selector);
      }
    }
    expect(loose).toEqual([]);
    expect(
      valueOf(
        `${ROOT}.video-grid--stage > .video-cell:not(.focused, :fullscreen, .video-cell--theatre)`,
        "container-type",
      ),
    ).toBe(parsed("container-type", "inline-size"));
  });
});
