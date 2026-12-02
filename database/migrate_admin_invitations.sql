USE findit_ai;
CREATE TABLE IF NOT EXISTS admin_invitations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(120) NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_by INT NOT NULL,
  consumed_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY(consumed_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_admin_invitation_lookup(token_hash,expires_at,consumed_at),
  INDEX idx_admin_invitation_creator(created_by)
);
