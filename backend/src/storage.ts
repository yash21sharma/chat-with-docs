import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

/** Files live at <uploadDir>/<userId>/<versionId>. Names never come from user input. */
export function versionPath(userId: string, versionId: string): string {
  return path.join(config.uploadDir, userId, versionId);
}

export async function saveVersionFile(userId: string, versionId: string, data: Buffer): Promise<string> {
  const p = versionPath(userId, versionId);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, data, { mode: 0o600 });
  return p;
}

export async function removeFile(p: string | null | undefined): Promise<void> {
  if (!p) return;
  await fs.rm(p, { force: true });
}

export async function removeUserFiles(userId: string): Promise<void> {
  await fs.rm(path.join(config.uploadDir, userId), { recursive: true, force: true });
}
