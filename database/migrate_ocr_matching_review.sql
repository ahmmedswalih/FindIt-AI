USE findit_ai;
-- Additive OCR quality/cache metadata and administrator review fields.
ALTER TABLE ocr_results
  ADD COLUMN IF NOT EXISTS normalized_text TEXT NULL AFTER recognized_text,
  ADD COLUMN IF NOT EXISTS useful_tokens JSON NULL AFTER normalized_text,
  ADD COLUMN IF NOT EXISTS processing_status VARCHAR(30) NOT NULL DEFAULT 'Pending' AFTER results,
  ADD COLUMN IF NOT EXISTS quality JSON NULL AFTER processing_status,
  ADD COLUMN IF NOT EXISTS processing_ms INT NULL AFTER quality,
  ADD COLUMN IF NOT EXISTS image_fingerprint CHAR(64) NULL AFTER processing_ms,
  ADD COLUMN IF NOT EXISTS error_message TEXT NULL AFTER image_fingerprint,
  ADD COLUMN IF NOT EXISTS processed_at DATETIME NULL AFTER error_message;
CREATE TABLE IF NOT EXISTS ocr_tokens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  report_type ENUM('lost','found') NOT NULL,
  item_id INT NOT NULL,
  token VARCHAR(120) NOT NULL,
  token_type ENUM('identifier','term') NOT NULL DEFAULT 'term',
  confidence DECIMAL(5,4) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY unique_ocr_token(report_type,item_id,token),
  INDEX idx_ocr_token_lookup(report_type,token,token_type),
  INDEX idx_ocr_token_item(report_type,item_id)
);
ALTER TABLE matches
  MODIFY COLUMN status ENUM('Suggested','Dismissed','Claimed','Confirmed') NOT NULL DEFAULT 'Suggested',
  ADD COLUMN IF NOT EXISTS reviewed_by INT NULL AFTER status,
  ADD COLUMN IF NOT EXISTS reviewed_at DATETIME NULL AFTER reviewed_by,
  ADD COLUMN IF NOT EXISTS review_reason TEXT NULL AFTER reviewed_at;
