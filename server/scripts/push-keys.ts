/**
 * Génère une paire de clés VAPID pour les notifications du navigateur (clients de la page QR).
 * À copier dans server/.env (ou les variables Railway / VPS) une fois pour toutes : changer
 * de clés désinscrit tous les téléphones déjà inscrits.
 *
 *   npm run push:keys -w server
 */
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY="${publicKey}"`);
console.log(`VAPID_PRIVATE_KEY="${privateKey}"`);
console.log(`VAPID_SUBJECT="mailto:contact@votre-restaurant.com"`);
