USE findit_ai;
-- Development password for both accounts: Campus123!
INSERT INTO users (name,email,password_hash,role,department,student_id) VALUES
('Student Demo','student@example.com','$2b$10$lnFdG.kZDcSa.jZCLM7YQ.JdA5ixNC8k84/YAxBhTMrkwCJUtQ2uq','Student','Computer Science','STU-2025-001'),
('Faculty Demo','faculty@example.com','$2b$10$lnFdG.kZDcSa.jZCLM7YQ.JdA5ixNC8k84/YAxBhTMrkwCJUtQ2uq','Faculty','Engineering','FAC-001'),
('Admin Demo','admin@example.com','$2b$10$lnFdG.kZDcSa.jZCLM7YQ.JdA5ixNC8k84/YAxBhTMrkwCJUtQ2uq','Admin','Campus Security','ADM-001');
INSERT INTO lost_items (user_id,title,category,description,location,item_date,status) VALUES (1,'Black Backpack','Bags','Black backpack with a blue keychain and laptop sleeve.','Library, 2nd Floor','2025-04-20 10:30:00','Open');
INSERT INTO found_items (user_id,title,category,description,location,item_date,status) VALUES (1,'Black Backpack','Bags','Black backpack found beside a study desk. Has a blue keychain.','Library, 2nd Floor','2025-04-20 10:40:00','Pending'),(1,'Silver iPhone 14','Phones','Silver phone with clear case found near food court.','Food Court','2025-04-18 12:00:00','Pending');
INSERT INTO matches (lost_item_id,found_item_id,score) VALUES (1,1,91.00);
INSERT INTO notifications(user_id,title,message,type) VALUES (1,'Potential match found','A black backpack may match your lost item.','match'),(1,'Welcome to FindIt AI','Your account is ready to use.','system');
