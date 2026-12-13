import { adminInvite, openDatabase } from './access.mjs';

try {
  const db = openDatabase(process.env.BOOKERS_PHOTO_DB || '.bookers/photos.sqlite');
  try {
    console.log(adminInvite(db, process.argv[2]));
  } finally {
    db.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
