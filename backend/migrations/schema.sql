CREATE DATABASE IF NOT EXISTS uploader_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE uploader_db;

CREATE TABLE IF NOT EXISTS uploads (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    total_size BIGINT UNSIGNED NOT NULL,
    chunk_size INT UNSIGNED NOT NULL,
    total_chunks INT UNSIGNED NOT NULL,
    status ENUM('UPLOADING', 'PROCESSING', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'UPLOADING',
    final_hash CHAR(64) NULL,
    zip_entries JSON NULL,
    total_zip_entries INT UNSIGNED NULL,
    error_message VARCHAR(500) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_uploads_status_updated (status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chunks (
    upload_id VARCHAR(64) NOT NULL,
    chunk_index INT UNSIGNED NOT NULL,
    status ENUM('PENDING', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
    size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
    received_at TIMESTAMP NULL,
    PRIMARY KEY (upload_id, chunk_index),
    INDEX idx_chunks_upload_status (upload_id, status),
    CONSTRAINT fk_chunks_upload
        FOREIGN KEY (upload_id) REFERENCES uploads(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
