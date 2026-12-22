# Gold's Gym System

Web management system for gym members, subscription plans, memberships, attendance check-in, and payments. Built with HTML, CSS, and JavaScript on the front end, Node.js and Express for the local API, and Firebase (Authentication, Cloud Firestore, and Hosting) for cloud storage and deployment.

## Run Locally

```bash
npm install
npm start
```

Open http://localhost:3000 (or http://localhost:3000/admin.html for the Admin Panel).

## Firebase Configuration

Sign-in uses Firebase Authentication (Google Sign-In) and data is stored in Cloud Firestore. Put your Firebase Web App credentials in `firebase-config.json`:

```json
{
  "apiKey": "",
  "authDomain": "",
  "projectId": "",
  "storageBucket": "",
  "messagingSenderId": "",
  "appId": ""
}
```

The first Firebase account to sign in automatically becomes the administrator. Prices are in EGP. Deploy `firestore.rules` so signed-in staff can read and write Firestore.

## Check-in Methods

On the **Attendance** page, staff can check in members using:
1. **Quick Search (Staff Lookup)**: Search by member name, code, phone, or email and click the member.
2. **Member Code**: Enter the member code (e.g., `GG-1`).
3. **4-Digit PIN**: Enter the member's 4-digit PIN (automatically generated per member and resettable from the member drawer).

An active membership records the visit and decrements remaining sessions; an expired or inactive membership is refused.

## Collections (Database Schema)

Cloud Firestore collections: `users`, `members`, `plans`, `memberships`, `attendance`, `payments`, and `settings`.

## Arabic Explanation Guide

See [EXPLANATION_AR.md](EXPLANATION_AR.md) for a complete Arabic walkthrough of the HTML, CSS, JavaScript, Firebase architecture, and database/dataset structure for academic presentation.
