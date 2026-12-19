import type { AttachmentUpload } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { filesToAttachments } from "@/components/composer/attachments";

/** A file of `size` bytes without allocating them. */
function file(name: string, size: number, type = "text/plain"): File {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}

const uploaded = (f: File): AttachmentUpload => ({
  uploadId: "0b6f2d4e-5c1a-4f3e-9d2b-7a8c9e0f1a2b",
  name: f.name,
  mediaType: f.type || "application/octet-stream",
  sizeBytes: f.size,
});

describe("filesToAttachments", () => {
  it("uploads files within the limit, and names too-large files and failed uploads", async () => {
    URL.createObjectURL = vi.fn(() => "blob:preview");
    const upload = vi.fn(async (f: File) => {
      if (f.name === "broken.bin") {
        throw new Error("broken.bin is larger than the 1 MB attachment limit");
      }
      return uploaded(f);
    });
    const { attachments, tooLarge, failed } = await filesToAttachments(
      [file("small.txt", 10), file("huge.log", 2 * 1024 * 1024), file("broken.bin", 10)],
      1,
      upload,
    );
    expect(tooLarge).toEqual(["huge.log"]);
    expect(failed).toEqual([
      { name: "broken.bin", message: expect.stringContaining("1 MB attachment limit") },
    ]);
    expect(attachments).toEqual([
      expect.objectContaining({
        type: "file",
        name: "small.txt",
        uploadId: "0b6f2d4e-5c1a-4f3e-9d2b-7a8c9e0f1a2b",
        sizeBytes: 10,
      }),
    ]);
    // The too-large file never left the browser.
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it("keeps an image's local preview as an object URL", async () => {
    URL.createObjectURL = vi.fn(() => "blob:preview");
    const { attachments } = await filesToAttachments(
      [file("shot.png", 10, "image/png")],
      1,
      async (f) => uploaded(f),
    );
    expect(attachments[0]).toMatchObject({
      type: "image",
      mediaType: "image/png",
      previewUrl: "blob:preview",
    });
  });
});
