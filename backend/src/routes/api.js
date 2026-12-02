import { Router } from 'express';
import { auth, admin, reporter } from '../middleware/auth.js';
import upload from '../middleware/upload.js';
import * as A from '../controllers/authController.js';
import * as I from '../controllers/itemController.js';
import * as C from '../controllers/appController.js';

const r = Router();

r.post('/auth/register', A.register);
r.post('/auth/login', A.login);
r.post('/auth/admin-register', A.registerAdminWithInvitation);
r.get('/auth/me', auth, A.me);
r.get('/users/profile', auth, C.profile);
r.put('/users/profile', auth, C.updateProfile);
r.get('/dashboard/me', auth, reporter, C.memberDashboard);

r.get('/items/matches', auth, I.matches);
r.get('/items/search', auth, reporter, I.search);
r.post('/items/:type(lost|found)', auth, reporter, upload.single('image'), I.create);
r.get('/items/:type(lost|found)', auth, I.list);
r.get('/items/:type(lost|found)/:id', auth, I.one);
r.put('/items/:type(lost|found)/:id', auth, upload.single('image'), I.update);
r.delete('/items/:type(lost|found)/:id', auth, I.remove);

r.post('/claims', auth, reporter, upload.single('proof_image'), C.createClaim);
r.get('/claims/my', auth, reporter, C.myClaims);
r.get('/claims/:id', auth, C.claim);
r.get('/notifications', auth, C.getNotifications);
r.patch('/notifications/:id/read', auth, C.readNotification);

r.get('/admin/dashboard', auth, admin, C.dashboard);
r.post('/admin/invitations', auth, admin, A.createAdminInvitation);
r.get('/admin/lost-items', auth, admin, (req, res, next) => { req.params.type = 'lost'; I.list(req, res, next); });
r.get('/admin/found-items', auth, admin, (req, res, next) => { req.params.type = 'found'; I.list(req, res, next); });
r.get('/admin/matches', auth, admin, I.matches);
r.get('/admin/matching-jobs', auth, admin, C.adminMatchingJobs);
r.post('/admin/matching/:type(lost|found)/:id/retry', auth, admin, C.retryMatching);
r.patch('/admin/matches/:id/review', auth, admin, C.reviewMatch);
r.get('/admin/claims/:id/evidence', auth, admin, C.claimEvidence);
r.get('/admin/ocr-results', auth, admin, C.adminOcrResults);
r.get('/admin/claims', auth, admin, C.adminClaims);
r.patch('/admin/claims/:id', auth, admin, C.reviewClaim);
r.get('/admin/users', auth, admin, C.adminUsers);
r.patch('/admin/users/:id/status', auth, admin, C.userStatus);

export default r;
