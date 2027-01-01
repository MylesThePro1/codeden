/**
 * Freebuff's own /model menu, as its CLI draws it. The list is never hard-coded: it is read
 * from the picker's rows (each a bordered card whose first line names the model and whose
 * second line carries the hour cost). Selection is the same keys a person presses: arrows to
 * the row, Enter to pick it — choosing a model in the CLI's picker is only a preference, and
 * spending still happens at send time, in Freebuff's own admission flow.
 */

/** The model id that means "whatever Freebuff has selected in its own menu". */
export const FREEBUFF_SELECTED_MODEL_ID = "freebuff";

/** One row of the menu, as its card showed it. */
export interface MenuModel {
  /** The row's name, as the menu displays it (its `displayName`). */
  name: string;
  /** The hour cost the menu showed, when it says one: "2x", "1x", "Free". */
  cost: string | undefined;
  /** The other chips the row carried, in menu order ("1x from 22:00", "1 of 4 starts"). */
  chips: string[];
  /** Whether this row held the picker's focus when it was read. */
  selected: boolean;
}

/** What one read of the picker screen found. */
export interface MenuScreen {
  models: MenuModel[];
  /** The picker was open: its key hint is on screen. */
  open: boolean;
  /** The "See all models" / "Show fewer" toggle is on screen. */
  toggle: boolean;
  /** The meter line's text (plan and daily hours), when the menu showed one. */
  balance: string | undefined;
}

/** What the picker's key hint line always carries, in some order. */
const MENU_HINTS = ["Enter select", "Esc cancel"];
/** The picker's collapsed/expanded toggle. */
const TOGGLE_LABELS = ["Show fewer", "See all "];
/** The reasoning-effort ladder's names, so a row's ` • Balanced` suffix leaves the name. */
const EFFORT_LABELS = ["Minimal", "Low", "Balanced", "High", "Extra high", "Max", "Ultra"];
/** Chips that describe the menu rather than the model. */
const IGNORED_CHIPS = new Set(["Recommended"]);

/** CodeDen's id for a menu row: the menu's own name, slugged. */
export function modelIdForName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * What a row's chips say about its cost, for CodeDen's model description. The multiplier is
 * the share of the hourly balance an hour on it uses ("2x": two hours of balance); a Free row
 * takes none of it. Everything else the menu said (a quota, an opening window) rides along.
 */
export function costDescription(model: MenuModel): string | undefined {
  const parts: string[] = [];
  if (model.cost === "Free") parts.push("Unlimited");
  else if (model.cost) parts.push(`${model.cost} hours per hour`);
  for (const chip of model.chips) parts.push(chip);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** The hour-cost and quota chips of one card's detail lines. */
function readChips(lines: string[]): { cost: string | undefined; chips: string[] } {
  const chips: string[] = [];
  let cost: string | undefined;
  for (const line of lines) {
    // A question the row is asking ("Enter to confirm.") is not a detail.
    if (/Enter\b/.test(line) || line.length > 80) continue;
    for (const raw of line.split("·")) {
      const chip = raw.trim();
      if (!chip || IGNORED_CHIPS.has(chip)) continue;
      if (/^\d+(\.\d+)?x$/.test(chip)) cost = chip;
      else if (/^free$/i.test(chip)) cost = "Free";
      else if (chips.length < 4 && !chips.includes(chip)) chips.push(chip);
    }
  }
  return { cost, chips };
}

/** A card's first content line: `› Name  tagline…`, the focus arrow leading the focused row. */
function nameOf(line: string): { name: string; selected: boolean } | undefined {
  const body = line.replace(/^[│|]\s*/, "").trim();
  const selected = body.startsWith("›");
  const text = selected ? body.slice(1).trim() : body;
  if (!text) return undefined;
  // Wide rows pad the name to a column (two spaces survive plainScreen); narrow rows join
  // name and tagline with " · ".
  let head: string | undefined = text.split(/ {2}/)[0];
  if (head === text && text.includes(" · ")) head = text.split(" · ")[0];
  if (!head) return undefined;
  // The chosen reasoning effort rides the name ("Name • Balanced"); it is not part of it.
  for (const effort of EFFORT_SUFFIXES) {
    if (head.endsWith(effort)) {
      head = head.slice(0, -effort.length).trim();
      break;
    }
  }
  return head ? { name: head, selected } : undefined;
}
const EFFORT_SUFFIXES = EFFORT_LABELS.map((label) => ` • ${label}`);

/**
 * Read one rendering of the model picker out of terminal text that already went through
 * `plainScreen`. Everything drawn earlier stays in a terminal's scroll buffer, so a card the
 * picker drew at any point is still in the text; rows already known keep their first place and
 * take their newest detail line.
 */
export function parseMenuScreen(text: string): MenuScreen {
  const lines = text.split("\n").map((l) => l.replace(/^│\s*|\s*│$/g, "").trimEnd());
  const open = lines.some((l) => MENU_HINTS.every((h) => l.includes(h)));
  const toggle = lines.some((l) => TOGGLE_LABELS.some((t) => l.includes(t)));
  const balance = lines.find((l) => /hours daily/.test(l))?.trim();

  const models: MenuModel[] = [];
  const byName = new Map<string, MenuModel>();
  let card: { lines: string[]; square: boolean } | undefined;
  for (const line of lines) {
    // Newer CLIs draw model rows with square corners; ads and the message box stay round.
    if (/^[╭┌]/.test(line)) {
      card = { lines: [], square: line.startsWith("┌") };
      continue;
    }
    if (/^[╰└]/.test(line)) {
      if (card) addCard(card.lines, models, byName, card.square);
      card = undefined;
      continue;
    }
    if (card) card.lines.push(line);
  }
  return { models, open, toggle, balance };
}

function addCard(
  lines: string[],
  models: MenuModel[],
  byName: Map<string, MenuModel>,
  square: boolean,
): void {
  const named = lines.map(nameOf).find(Boolean);
  // A box that is not a model row: an ad (its title ends "Ad"), the message box, a banner.
  if (!named || /\bAd$/.test(named.name) || /\sAd\s*$/.test(lines[0] ?? "")) return;
  if (/^Enter a coding task/.test(named.name)) return;
  const { cost, chips } = readChips(lines.slice(1));
  // A square box with no hour cost is a notice ("May use data for AI training"), not a model.
  if (square && cost === undefined) return;
  const seen = byName.get(named.name);
  if (seen) {
    seen.cost = cost ?? seen.cost;
    for (const chip of chips) if (!seen.chips.includes(chip)) seen.chips.push(chip);
    if (named.selected) seen.selected = true;
    return;
  }
  const model: MenuModel = {
    name: named.name,
    cost,
    chips,
    selected: named.selected,
  };
  byName.set(named.name, model);
  models.push(model);
}
