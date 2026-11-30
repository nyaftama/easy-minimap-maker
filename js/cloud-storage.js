// cloud-storage.js
// Firebase Authentication および Cloud Firestore プロジェクト管理モジュール

import { auth, db } from './firebase-config.js?v=1.04';
import {
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signInWithPopup,
    reauthenticateWithPopup,
    GoogleAuthProvider,
    signOut as firebaseSignOut,
    deleteUser
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
    collection,
    doc,
    addDoc,
    getDoc,
    getDocs,
    updateDoc,
    deleteDoc,
    query,
    orderBy,
    writeBatch
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const RECENT_LOGIN_THRESHOLD_MS = 4 * 60 * 1000;
const FIRESTORE_BATCH_LIMIT = 450;

export class CloudStorage {
    constructor() {
        this.auth = auth;
        this.db = db;
        this.currentUser = this.auth?.currentUser || null;
        this.currentProjectId = null;
        this.onUserChangeCallbacks = [];

        if (this.auth) {
            onAuthStateChanged(this.auth, (user) => {
                this.currentUser = user || null;
                if (!this.currentUser) {
                    this.currentProjectId = null;
                }
                console.log('[CloudStorage] Auth state changed:', this.currentUser?.email || 'signed-out');
                this._notifyUserChange();
            });
        }
    }

    /**
     * ユーザー変更リスナーの登録
     * @param {(user: import('firebase/auth').User | null) => void} callback
     */
    onUserChange(callback) {
        if (typeof callback === 'function') {
            this.onUserChangeCallbacks.push(callback);
            callback(this.currentUser);
        }
    }

    _notifyUserChange() {
        this.onUserChangeCallbacks.forEach((cb) => {
            try { cb(this.currentUser); } catch (e) { console.error(e); }
        });
    }

    _requireAuth() {
        if (!this.auth || !this.db) {
            throw new Error('Firebase クライアントが初期化されていません');
        }
        const user = this.auth.currentUser || this.currentUser;
        if (!user) {
            throw new Error('ログインが必要です');
        }
        return user;
    }

    /**
     * メールアドレスとパスワードでサインイン
     */
    async signInWithPassword(email, password) {
        if (!this.auth) throw new Error('Firebase クライアントが初期化されていません');
        const credential = await signInWithEmailAndPassword(this.auth, email, password);
        return { user: credential.user };
    }

    /**
     * メールアドレスとパスワードでサインアップ（新規登録）
     */
    async signUpWithPassword(email, password) {
        if (!this.auth) throw new Error('Firebase クライアントが初期化されていません');
        const credential = await createUserWithEmailAndPassword(this.auth, email, password);
        return { user: credential.user, session: true };
    }

    /**
     * ソーシャルログイン (Google)
     * @param {'google'} provider
     */
    async signInWithOAuth(provider) {
        if (!this.auth) throw new Error('Firebase クライアントが初期化されていません');
        if (provider !== 'google') {
            throw new Error(`サポートされていないログインプロバイダです: ${provider}`);
        }
        const googleProvider = new GoogleAuthProvider();
        const credential = await signInWithPopup(this.auth, googleProvider);
        return { user: credential.user };
    }

    /**
     * サインアウト（ログアウト）
     */
    async signOut() {
        if (!this.auth) return;
        await firebaseSignOut(this.auth);
        this.currentProjectId = null;
    }

    /**
     * アカウント削除（Firestore のユーザー配下データを削除した上で Firebase Auth アカウントを削除）
     */
    async deleteAccount() {
        if (!this.auth || !this.db) {
            throw new Error('Firebase クライアントが初期化されていません');
        }
        const user = this.auth.currentUser;
        if (!user) throw new Error('ログインしていません');

        // deleteUser() が auth/requires-recent-login で失敗する前に再認証状態を確認し、
        // 削除できない状態で Firestore のデータだけ消えてしまうのを防ぐ
        const lastSignInMs = user.metadata?.lastSignInTime
            ? Date.parse(user.metadata.lastSignInTime)
            : 0;
        const isStaleSession = !lastSignInMs || (Date.now() - lastSignInMs > RECENT_LOGIN_THRESHOLD_MS);

        if (isStaleSession) {
            const isGoogleUser = Array.isArray(user.providerData) &&
                user.providerData.some((info) => info?.providerId === 'google.com');
            if (isGoogleUser) {
                await reauthenticateWithPopup(user, new GoogleAuthProvider());
            } else {
                const err = new Error('アカウントを削除するには再ログインが必要です。一度ログアウトしてログインし直した上で、再度お試しください。');
                err.code = 'auth/requires-recent-login';
                throw err;
            }
        }

        const projectsRef = collection(this.db, 'users', user.uid, 'projects');
        const snapshot = await getDocs(projectsRef);
        const docs = snapshot.docs;
        for (let i = 0; i < docs.length; i += FIRESTORE_BATCH_LIMIT) {
            const batch = writeBatch(this.db);
            docs.slice(i, i + FIRESTORE_BATCH_LIMIT).forEach((d) => batch.delete(d.ref));
            await batch.commit();
        }

        await deleteUser(user);
        this.currentProjectId = null;
        return true;
    }

    /**
     * プロジェクト一覧を取得（更新日時の降順）
     */
    async listProjects() {
        const user = this._requireAuth();
        const projectsRef = collection(this.db, 'users', user.uid, 'projects');
        const q = query(projectsRef, orderBy('updated_at', 'desc'));
        const snapshot = await getDocs(q);
        return snapshot.docs.map((d) => ({
            id: d.id,
            ...d.data()
        }));
    }

    /**
     * プロジェクトを保存（新規作成または既存上書き）
     * @param {string} name - プロジェクト名
     * @param {object} projectData - state の全データ
     * @param {string|null} projectId - 指定時の対象ID
     * @param {boolean} forceNew - true の場合は常に新規作成
     */
    async saveProject(name, projectData, projectId = null, forceNew = false) {
        if (!this.auth || !this.db) {
            throw new Error('Firebase クライアントが初期化されていません');
        }
        const user = this.auth.currentUser || this.currentUser;
        if (!user) throw new Error('プロジェクトを保存するにはログインが必要です');

        const targetId = forceNew ? null : (projectId || this.currentProjectId);
        const now = new Date().toISOString();

        if (targetId) {
            const docRef = doc(this.db, 'users', user.uid, 'projects', targetId);
            await updateDoc(docRef, {
                name: name,
                data: projectData,
                updated_at: now
            });
            this.currentProjectId = targetId;
            return { id: targetId, name, data: projectData, updated_at: now };
        } else {
            const payload = {
                name: name,
                data: projectData,
                created_at: now,
                updated_at: now
            };
            const projectsRef = collection(this.db, 'users', user.uid, 'projects');
            const docRef = await addDoc(projectsRef, payload);
            this.currentProjectId = docRef.id;
            return { id: docRef.id, ...payload };
        }
    }

    /**
     * プロジェクト名の変更（リネーム）
     */
    async renameProject(projectId, newName) {
        const user = this._requireAuth();
        const now = new Date().toISOString();
        const docRef = doc(this.db, 'users', user.uid, 'projects', projectId);
        await updateDoc(docRef, {
            name: newName,
            updated_at: now
        });
        return { id: projectId, name: newName, updated_at: now };
    }

    /**
     * 特定のプロジェクトを取得
     */
    async loadProject(projectId) {
        const user = this._requireAuth();
        const docRef = doc(this.db, 'users', user.uid, 'projects', projectId);
        const snap = await getDoc(docRef);
        if (!snap.exists()) {
            throw new Error('プロジェクトが見つかりません');
        }
        this.currentProjectId = snap.id;
        return {
            id: snap.id,
            ...snap.data()
        };
    }

    /**
     * プロジェクトを削除
     */
    async deleteProject(projectId) {
        const user = this._requireAuth();
        const docRef = doc(this.db, 'users', user.uid, 'projects', projectId);
        await deleteDoc(docRef);
        if (this.currentProjectId === projectId) {
            this.currentProjectId = null;
        }
        return true;
    }
}
