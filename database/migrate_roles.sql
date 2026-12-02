USE findit_ai;
-- Backward-compatible role/access migration. It changes neither existing users nor reports.
ALTER TABLE users MODIFY COLUMN role ENUM('Student','Faculty','Admin') NOT NULL DEFAULT 'Student';
CREATE TABLE IF NOT EXISTS admin_activity (
  id INT AUTO_INCREMENT PRIMARY KEY,
  admin_id INT NOT NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id INT NOT NULL,
  details JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(admin_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX idx_admin_activity_created(created_at),
  INDEX idx_admin_activity_entity(entity_type,entity_id)
);
CREATE TABLE IF NOT EXISTS ocr_results (
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_type ENUM('lost','found') NOT NULL,
  item_id INT NOT NULL,
  recognized_text TEXT,
  results JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY unique_ocr_report(report_type,item_id),
  INDEX idx_ocr_report(report_type,item_id)
);
