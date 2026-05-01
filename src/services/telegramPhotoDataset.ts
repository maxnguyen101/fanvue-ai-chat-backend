import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function isImageFile(name: string): boolean {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

/** Directory of paired images (e.g. `final_dataset/01.png`). Gitignored by default; copy onto the server or set an absolute path. */
export function resolveTelegramPhotoDatasetDir(): string {
  const env = process.env.TELEGRAM_PHOTO_DATASET_DIR?.trim();

  if (env) {
    return path.isAbsolute(env) ? env : path.join(process.cwd(), env);
  }

  return path.join(process.cwd(), "final_dataset");
}

export function isTelegramReplyPhotoEnabled(): boolean {
  return process.env.TELEGRAM_REPLY_WITH_PHOTO !== "false";
}

/** Random image path from the dataset dir, or undefined if disabled / missing / empty. */
export async function pickTelegramDatasetPhotoPath(): Promise<string | undefined> {
  if (!isTelegramReplyPhotoEnabled()) {
    return undefined;
  }

  const dir = resolveTelegramPhotoDatasetDir();

  let names: string[];

  try {
    names = await fs.readdir(dir);
  } catch {
    return undefined;
  }

  const files = names.filter(isImageFile).map((n) => path.join(dir, n));

  if (files.length === 0) {
    return undefined;
  }

  return files[crypto.randomInt(0, files.length)];
}
