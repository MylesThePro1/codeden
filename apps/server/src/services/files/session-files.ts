import type {
  SessionFileContent,
  SessionFileList,
  WriteSessionFileRequest,
  WriteSessionFileResponse,
} from "@codeden/contracts";
import { DiskWorkspace } from "@codeden/providers";
import { ServiceError } from "../errors";
import type { WorkspaceFs } from "../workspace-fs/workspace-fs";
import { workspaceHttpError } from "../workspace-fs/workspace-fs";

const MAX_READ_BYTES = 1024 * 1024;

/** The files panel's own error codes, kept from before workspaces could be remote. */
const FILES_ERRORS = {
  cwd_missing: { code: "folder_not_found", message: "The session folder no longer exists" },
  not_found: { code: "file_not_found", message: "No such file" },
};

/**
 * List a session's working directory for the files panel (§12.3), wherever it is (`WorkspaceFs`):
 * depth-first, folders first, `.git` and `node_modules` skipped, capped at 5000 entries.
 * Symlinks are listed but not followed.
 */
export async function listSessionFiles(fs: WorkspaceFs): Promise<SessionFileList> {
  try {
    const { entries, truncated } = await fs.list();
    return { root: fs.root, entries, truncated };
  } catch (error) {
    throw workspaceHttpError(error, FILES_ERRORS);
  }
}

/** The same listing of a project folder on the server's disk (the composer's `@` menu). */
export function listFolderFiles(root: string, home: string): SessionFileList {
  try {
    return { root, ...new DiskWorkspace(root, home).list() };
  } catch (error) {
    throw workspaceHttpError(error, FILES_ERRORS);
  }
}

/** Read one file (first 1 MB) from a session's working directory, inside the path guard. */
export async function readSessionFile(fs: WorkspaceFs, path: string): Promise<SessionFileContent> {
  try {
    const { bytes, sizeBytes } = await fs.read(path, 0, MAX_READ_BYTES);
    const binary = bytes.subarray(0, 8000).includes(0);
    return {
      path: path.replace(/\\/g, "/"),
      content: binary ? "" : bytes.toString("utf8"),
      sizeBytes,
      binary,
      truncated: sizeBytes > MAX_READ_BYTES,
    };
  } catch (error) {
    throw workspaceHttpError(error, FILES_ERRORS);
  }
}

/**
 * Save an edited text file (the Files panel's Edit mode, §12.3) through the workspace guard:
 * only files the viewer showed whole (not binary, not cut off) may be written, and always as
 * UTF-8, so `WorkspaceFs.writeFile`'s path guards apply (`.git`, credential and agent
 * permission files stay refused).
 */
export async function writeSessionFile(
  fs: WorkspaceFs,
  req: WriteSessionFileRequest,
): Promise<WriteSessionFileResponse> {
  try {
    // What the viewer would refuse, Edit refuses too: the file must exist, be text and fit.
    const { bytes, sizeBytes } = await fs.read(req.path, 0, MAX_READ_BYTES);
    if (bytes.subarray(0, 8000).includes(0)) {
      throw new ServiceError(415, "binary_file", "Binary files can't be edited as text");
    }
    if (sizeBytes > MAX_READ_BYTES) {
      throw new ServiceError(413, "file_too_large", "Files over 1 MB can't be edited here");
    }
    const written = Buffer.from(req.content, "utf8");
    await fs.writeFile(req.path, written);
    return { path: req.path.replace(/\\/g, "/"), sizeBytes: written.length };
  } catch (error) {
    throw workspaceHttpError(error, FILES_ERRORS);
  }
}
