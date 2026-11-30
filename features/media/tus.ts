/**
 * Minimal resumable upload client for the TUS 1.0.0 endpoint of Supabase Storage
 * (`/storage/v1/upload/resumable`), written with `fetch` so no dependency is needed.
 *
 * Protocol (https://tus.io/protocols/resumable-upload, creation extension):
 *   POST  <endpoint>      Upload-Length, Upload-Metadata        -> 201, Location: <upload URL>
 *   PATCH <upload URL>    Upload-Offset, body = next chunk      -> 204, Upload-Offset: <new offset>
 *   HEAD  <upload URL>                                          -> 200, Upload-Offset: <stored bytes>
 *
 * Supabase requires chunks of exactly 6 MB (the last one may be smaller). After a failed
 * chunk the client asks the server how many bytes it holds (HEAD) and continues from there,
 * so a dropped connection does not restart the file.
 *
 * Pure apart from the injected `fetch`: unit-tested with a fake server.
 */

export const TUS_VERSION = "1.0.0";

export type TusUploadOptions = {
  /** The resumable endpoint, for example `https://<project>.supabase.co/storage/v1/upload/resumable`. */
  endpoint: string;
  /** Sent with every request (authorization, apikey). */
  headers: Readonly<Record<string, string>>;
  file: Blob;
  /** `bucketName`, `objectName`, `contentType`, `cacheControl`. */
  metadata: Readonly<Record<string, string>>;
  chunkSize: number;
  /** Called with the bytes the server has confirmed. */
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
  /** Retries per chunk before giving up. Default 3. */
  maxRetries?: number;
  /** Base delay between retries; doubled each time. Default 1000. */
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
};

export class TusUploadError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "TusUploadError";
    this.status = status;
  }
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** `Upload-Metadata` header: comma-separated `key base64(value)` pairs. */
export function encodeTusMetadata(metadata: Readonly<Record<string, string>>): string {
  return Object.entries(metadata)
    .map(([key, value]) => `${key} ${encodeBase64(value)}`)
    .join(",");
}

function readOffset(response: Response): number | null {
  const raw = response.headers.get("Upload-Offset");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/** 4xx answers (except "conflict" and "locked", which mean "ask for the offset") are final. */
function isFinal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 409 && status !== 423 && status !== 408 && status !== 429;
}

/** Uploads `file` in chunks. Resolves when the server holds every byte. */
export async function tusUpload(options: TusUploadOptions): Promise<void> {
  const {
    endpoint,
    headers,
    file,
    metadata,
    chunkSize,
    onProgress,
    signal,
    maxRetries = 3,
    retryDelayMs = 1000,
    fetchImpl = fetch,
  } = options;
  const total = file.size;
  const base = { ...headers, "Tus-Resumable": TUS_VERSION };

  const created = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      ...base,
      "Upload-Length": String(total),
      "Upload-Metadata": encodeTusMetadata(metadata),
    },
    signal,
  });
  if (created.status !== 201) {
    throw new TusUploadError("The upload could not be started.", created.status);
  }
  const location = created.headers.get("Location");
  if (!location) throw new TusUploadError("The storage server did not return an upload address.", created.status);
  const uploadUrl = new URL(location, endpoint).toString();

  async function storedOffset(): Promise<number> {
    const head = await fetchImpl(uploadUrl, { method: "HEAD", headers: base, signal });
    const offset = readOffset(head);
    if (!head.ok || offset === null) throw new TusUploadError("The upload could not be resumed.", head.status);
    return offset;
  }

  let offset = 0;
  let failures = 0;
  onProgress?.(0, total);

  while (offset < total) {
    const chunk = file.slice(offset, offset + chunkSize);
    try {
      const response = await fetchImpl(uploadUrl, {
        method: "PATCH",
        headers: {
          ...base,
          "Upload-Offset": String(offset),
          "Content-Type": "application/offset+octet-stream",
        },
        body: chunk,
        signal,
      });
      if (response.status === 204 || response.status === 200) {
        offset = readOffset(response) ?? offset + chunk.size;
        failures = 0;
        onProgress?.(Math.min(offset, total), total);
        continue;
      }
      if (isFinal(response.status)) {
        throw new TusUploadError("The storage server refused the file.", response.status);
      }
      throw new TusUploadError("A part of the file could not be sent.", response.status);
    } catch (error) {
      if (isAbort(error)) throw error;
      if (error instanceof TusUploadError && error.status !== null && isFinal(error.status)) throw error;
      failures += 1;
      if (failures > maxRetries) {
        throw error instanceof TusUploadError
          ? error
          : new TusUploadError("The connection was lost while uploading. Try again.");
      }
      await wait(retryDelayMs * 2 ** (failures - 1), signal);
      // Continue from what the server really holds, not from what this client believes.
      try {
        offset = await storedOffset();
        onProgress?.(Math.min(offset, total), total);
      } catch (resumeError) {
        if (isAbort(resumeError)) throw resumeError;
        // Keep the offset; the next PATCH is counted as another failure if it is wrong.
      }
    }
  }
}
