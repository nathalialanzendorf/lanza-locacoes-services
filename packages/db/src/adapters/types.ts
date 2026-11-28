export type DbBackend = "postgres" | "none";

export type SaveJsonDocumentOptions = {
  description?: string;
  mkdir?: boolean;
  trailingNewline?: boolean;
};

export interface JsonDocumentAdapter {
  exists(storeName: string, filePath: string): boolean;
  load<T>(storeName: string, filePath: string): T;
  save(
    storeName: string,
    filePath: string,
    data: Record<string, unknown>,
    options?: SaveJsonDocumentOptions,
  ): void;
  loadAsync<T>(storeName: string, filePath: string): Promise<T | null>;
  saveAsync(
    storeName: string,
    filePath: string,
    data: Record<string, unknown>,
    options?: SaveJsonDocumentOptions,
  ): Promise<void>;
}
