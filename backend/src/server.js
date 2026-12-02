import app from './app.js';
import db from './config/db.js';
import { startMatchingWorker } from './services/matchingService.js';

const port = process.env.PORT || 5000;
db.getConnection().then((connection) => {
  connection.release();
  app.listen(port, () => {
    console.log(`FindIt API running on http://localhost:${port}`);
    startMatchingWorker();
  });
}).catch((error) => {
  console.error('Database connection failed:', error.message);
  process.exit(1);
});
