/** Keeps the last `limit` characters written to it (ANSI colour codes stripped). */
export class TailBuffer {
  private text = "";
  constructor(private readonly limit: number) {}
  append(chunk: string): void {
    this.text = (this.text + chunk).slice(-this.limit * 2);
  }
  value(): string | undefined {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes
    const clean = this.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trim();
    return clean ? clean.slice(-this.limit) : undefined;
  }
}
