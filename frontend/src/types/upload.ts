export type ChunkStatus = 'PENDING' | 'UPLOADING' | 'SUCCESS' | 'ERROR';

export type UploadServerStatus = 'UPLOADING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface ChunkState {
  index: number;
  status: ChunkStatus;
  attempts: number;
  loadedBytes: number;
  totalBytes: number;
  lastError?: string;
}

export interface ZipEntryItem {
  name: string;
  isDir: boolean;
  size: number;
  compressedSize: number;
  itemCount: number;
}

export type ZipEntryValue = string | ZipEntryItem;

export interface UploadStatusResponse {
  uploadId: string;
  filename: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  status: UploadServerStatus;
  completedChunks: number[];
  finalHash: string | null;
  zipEntries: ZipEntryValue[] | null;
  totalZipEntries: number | null;
  errorMessage: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface UploadSummaryItem {
  uploadId: string;
  filename: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  completedCount: number;
  status: UploadServerStatus;
  finalHash: string | null;
  zipEntries: ZipEntryValue[] | null;
  totalZipEntries: number | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkUploadResult {
  uploadId: string;
  chunkIndex: number;
  bytesWritten?: number;
  chunkSha256?: string;
  peakMemoryBytes?: number;
  status: 'COMPLETED' | 'ALREADY_COMPLETED';
  uploadStatus: UploadServerStatus;
  upload?: UploadStatusResponse;
}

export interface HealthStatus {
  status: string;
  phpVersion: string;
  memoryUsageBytes: number;
  memoryLimit: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface PersistedUploadHint {
  uploadId: string;
  filename: string;
  totalSize: number;
  totalChunks: number;
}
