export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ImageCheck = { ok: true } | { ok: false; message: string };

/** Client-side pre-check only; the API remains the authoritative validator. */
export function checkImageFile(file: { size: number; type: string }): ImageCheck {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type))
    return { ok: false, message: "Use uma imagem PNG, JPEG ou WebP." };
  if (file.size <= 0) return { ok: false, message: "Arquivo vazio." };
  if (file.size > IMAGE_MAX_BYTES)
    return { ok: false, message: "A imagem excede 5 MB." };
  return { ok: true };
}

/** Target size after optimisation: keep aspect ratio, long edge capped. */
export function fitWithin(w: number, h: number, maxEdge = 1600) {
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}
