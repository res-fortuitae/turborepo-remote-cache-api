/** Hex artifact hashes, as Turbo sends them. */
export const HASH = /^[a-fA-F0-9]{1,256}$/;

const ARTIFACTS = /^\/v8\/artifacts(?:\/([^/]+))?\/?$/;

export const isMultipartPath = (path: string) =>
  path === "/v8/x/uploads" || path.startsWith("/v8/x/uploads/");

/**
 * A request path the cache API answers, read from the raw URL path: a
 * multipart upload path, or `/v8/artifacts` with an optional `segment`,
 * lowercased when it is a hash.
 */
export interface CachePath {
  readonly multipart: boolean;
  readonly segment: string | undefined;
}

/** Classify a raw URL path; `undefined` when the cache API does not serve it. */
export const cachePath = (pathname: string): CachePath | undefined => {
  if (isMultipartPath(pathname)) return { multipart: true, segment: undefined };
  const match = ARTIFACTS.exec(pathname);

  if (match === null) return undefined;
  const raw = match[1];

  return { multipart: false, segment: raw && HASH.test(raw) ? raw.toLowerCase() : raw };
};

/** The artifact hash a path names, if any. */
export const pathHash = ({ segment }: CachePath) =>
  segment && HASH.test(segment) ? segment : undefined;
