// firebase-config.js
// Firebase App / Auth / Cloud Firestore initialization

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

export const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyDpylc1bv35WQn_oRSF75WMHyYip5FWRd0',
    authDomain: 'nyaftama-easy-minimap.firebaseapp.com',
    projectId: 'nyaftama-easy-minimap',
    storageBucket: 'nyaftama-easy-minimap.firebasestorage.app',
    messagingSenderId: '182789538795',
    appId: '1:182789538795:web:56974e8c3c878c117f0fae',
    measurementId: 'G-JDH05HMLXQ'
};

export const firebaseApp = initializeApp(FIREBASE_CONFIG);
export const auth = getAuth(firebaseApp);
export const db = getFirestore(firebaseApp);
