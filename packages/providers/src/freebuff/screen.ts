/** Terminal output as plain lines: enough to read a message or an ad, not a terminal. */
export function plainScreen(raw: string): string {
  return (
    raw
      // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
      .replace(/\x1b\[\d+;\d*H/g, "\n")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
      .replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]/g, "")
      .replace(/[ \t]{2,}/g, "  ")
      .replace(/\r/g, "")
      .replace(/\n\s*\n+/g, "\n")
  );
}

/** The ads Freebuff showed, each on one line, so CodeDen can show them to the user too. */
export function adsOn(screen: string): string[] {
  const lines = screen.split("\n").map((l) => l.replace(/^│\s*|\s*│$/g, "").trim());
  const ads = lines.flatMap((line, i) => {
    const title = /^(.*\S)\s*\bAd$|^(.*[^\sA-Z])Ad$/.exec(line);
    if (!title) return [];
    const rest: string[] = [];
    for (const next of lines.slice(i + 1, i + 5)) {
      if (!next || /^[╭╰┌└]/.test(next)) break;
      rest.push(next);
    }
    return [[title[1] ?? title[2], ...rest].join(" · ").replace(/\s+/g, " ")];
  });
  return [...new Set(ads)];
}
