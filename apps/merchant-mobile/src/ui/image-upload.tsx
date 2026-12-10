import { useEffect, useRef, useState } from "react";
import { Camera, ImagePlus, Trash2 } from "lucide-react";
import { api, epoch } from "../client";
import { randomId } from "../runtime";
import { checkImageFile, fitWithin } from "./image-rules";
import { Message } from "./kit";

async function optimise(file: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(file);
    const { width, height } = fitWithin(bmp.width, bmp.height);
    if (width === bmp.width && file.size < 1_500_000) return file;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, width, height);
    const type = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob(r, type, 0.86),
    );
    if (blob && blob.size < file.size)
      return new File([blob], file.name.replace(/\.\w+$/, "") + (type === "image/png" ? ".png" : ".jpg"), { type });
  } catch {
    /* fall back to the original file; the API validates authoritatively */
  }
  return file;
}

/**
 * Gallery + camera picker with preview, cancel and upload. Uses the system
 * file chooser (no extra native plugin / no extra Android permission).
 * `uploadPath` receives multipart field `image`. `extraFields` carries
 * concurrency data (e.g. expectedVersion) required by the endpoint.
 */
export function ImageUpload({
  currentUrl,
  uploadPath,
  deletePath,
  extraFields,
  canEdit = true,
  onDone,
}: {
  currentUrl?: string | null;
  uploadPath: string;
  deletePath?: string;
  extraFields?: Record<string, string>;
  canEdit?: boolean;
  onDone?: () => void;
}) {
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return setPreview(undefined);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  async function pick(list: FileList | null) {
    setError("");
    const f = list?.[0];
    if (!f) return; // selection cancelled
    const raw = checkImageFile(f);
    if (!raw.ok) return setError(raw.message);
    const opt = await optimise(f);
    const checked = checkImageFile(opt);
    if (!checked.ok) return setError(checked.message);
    setFile(opt);
  }
  async function send(method: "POST" | "DELETE") {
    if (busy) return;
    setBusy(true);
    setError("");
    const captured = epoch.generation;
    try {
      if (method === "POST" && file) {
        const form = new FormData();
        form.append("image", file, file.name);
        for (const [k, v] of Object.entries(extraFields ?? {})) form.append(k, v);
        await api(uploadPath, {
          method,
          body: form,
          headers: { "Idempotency-Key": randomId() },
          timeoutMs: 60_000,
        });
      } else if (method === "DELETE" && deletePath) {
        await api(deletePath, { method });
      }
      epoch.assert(captured);
      setFile(null);
      onDone?.();
    } catch (e) {
      if (captured === epoch.generation)
        setError(
          e instanceof Error
            ? e.message
            : "Resposta incerta. Atualize e confira a imagem antes de repetir.",
        );
    } finally {
      if (captured === epoch.generation) setBusy(false);
    }
  }
  const shown = preview ?? currentUrl ?? undefined;
  return (
    <div className="image-upload">
      {shown ? (
        <img src={shown} alt="Imagem" className="image-upload-preview" />
      ) : (
        <div className="image-upload-preview empty">Sem imagem</div>
      )}
      {canEdit && (
        <div className="btn-row">
          <input ref={gallery} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
          <input ref={camera} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
          <button type="button" className="ghost-btn" disabled={busy} onClick={() => gallery.current?.click()}>
            <ImagePlus size={18} /> Galeria
          </button>
          <button type="button" className="ghost-btn" disabled={busy} onClick={() => camera.current?.click()}>
            <Camera size={18} /> Câmera
          </button>
          {file && (
            <>
              <button type="button" className="primary-btn" disabled={busy} onClick={() => void send("POST")}>
                {busy ? "Enviando…" : "Salvar imagem"}
              </button>
              <button type="button" className="ghost-btn" disabled={busy} onClick={() => setFile(null)}>
                Cancelar
              </button>
            </>
          )}
          {!file && currentUrl && deletePath && (
            <button type="button" className="ghost-btn" disabled={busy} onClick={() => void send("DELETE")}>
              <Trash2 size={18} /> Remover
            </button>
          )}
        </div>
      )}
      {error && <Message error>{error}</Message>}
    </div>
  );
}
