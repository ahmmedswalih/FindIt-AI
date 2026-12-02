USE findit_ai;
-- Tracks asynchronous CLIP/Qdrant indexing and matching attempts. Existing reports and matches are unchanged.
CREATE TABLE IF NOT EXISTS matching_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_type ENUM('lost','found') NOT NULL,
  item_id INT NOT NULL,
  status ENUM('Queued','Processing','Completed','Failed') NOT NULL DEFAULT 'Queued',
  attempts INT NOT NULL DEFAULT 0,
  suggestion_count INT NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  started_at DATETIME NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY unique_matching_job(report_type,item_id),
  INDEX idx_matching_job_status(status,updated_at)
);
