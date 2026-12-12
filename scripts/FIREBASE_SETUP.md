# Firebase Firestore Real-Time Sync Setup (Free Spark Plan)

`lapwork` uses a private high-entropy Sync Room Key in Firebase Firestore to sync your active lecture timer and sessions in real time between Windows and your Android companion app at zero cost.

## 6-Step Setup

1. **Create a Firebase Project:** Open [console.firebase.google.com](https://console.firebase.google.com), click **Add project**, and stay on the free **Spark Plan** (no billing required).
2. **Register a Web App:** On Project Overview, click the **Web (`</>`)** icon, register an app (e.g., `lapwork`), and copy the `firebaseConfig` object.
3. **Enable Cloud Firestore:** In the left sidebar go to **Build -> Firestore Database -> Create database** (choose a nearby region such as `asia-south1 (Mumbai)` and start in **Production mode**).
4. **Paste Security Rules:** Open the **Rules** tab in Firestore, paste [`scripts/firestore.rules`](./firestore.rules), and click **Publish**.
5. **Configure lapwork on Windows:**
   - Open **Settings -> Cloud Sync (Windows <-> Android)**.
   - Paste your `firebaseConfig` JSON (or the raw `const firebaseConfig = { ... }` snippet) into **Firebase Config JSON**.
   - Click **Generate New Key** to create a 27-character `lw-...` Sync Room Key, toggle **Enable Real-Time Sync** on, and click **Save & Connect**.
   - Click **Test Cloud Sync** to verify Firestore read/write connectivity.
6. **Connect Android Companion:** Copy the exact same **Firebase Config JSON** and **Sync Room Key** into the Android app so both devices sync live.
