// Vérifie que google-services.json (Firebase) correspond bien à l'application Android Appresto.
const path = process.argv[2];
const config = require(require("node:path").resolve(path));
const pkg = "com.restoapp.pos";
const ok = (config.client ?? []).some((c) => c.client_info?.android_client_info?.package_name === pkg);
if (!ok) {
  console.error(`google-services.json ne déclare pas l'application ${pkg} : ajoutez-la dans la console Firebase.`);
  process.exit(1);
}
console.log(`Firebase : projet ${config.project_info?.project_id}, application ${pkg}`);
