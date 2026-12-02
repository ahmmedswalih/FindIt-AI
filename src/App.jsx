import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import { Home, About, How, Access, Auth, AdminRegistration } from './pages/Public';
import { StudentDashboard, ReportLost, ReportFound, SearchItems, Details, Matches, Claim, MyClaims, Notifications, Profile } from './pages/Student';
import { AdminDashboard, ManageLost, ManageFound, ManageClaims, Users, AdminMatches, AdminOcrResults } from './pages/Admin';

const homeFor = (role) => role === 'Admin' ? '/admin' : role === 'Faculty' ? '/faculty' : '/student';
function Guard({ roles, children }) { const { user, authLoading } = useApp(); if (authLoading) return <div className="app-loading">Checking your session…</div>; return !user ? <Navigate to="/access" replace/> : !roles.includes(user.role) ? <Navigate to={homeFor(user.role)} replace/> : children; }
const memberRoutes = (base, role) => <>
  <Route path={base} element={<Guard roles={[role]}><StudentDashboard/></Guard>}/>
  <Route path={`${base}/report-lost`} element={<Guard roles={[role]}><ReportLost/></Guard>}/>
  <Route path={`${base}/report-found`} element={<Guard roles={[role]}><ReportFound/></Guard>}/>
  <Route path={`${base}/search`} element={<Guard roles={[role]}><SearchItems/></Guard>}/>
  <Route path={`${base}/item/:type/:id`} element={<Guard roles={[role]}><Details/></Guard>}/>
  <Route path={`${base}/matches`} element={<Guard roles={[role]}><Matches/></Guard>}/>
  <Route path={`${base}/claim`} element={<Guard roles={[role]}><Claim/></Guard>}/>
  <Route path={`${base}/claims`} element={<Guard roles={[role]}><MyClaims/></Guard>}/>
  <Route path={`${base}/notifications`} element={<Guard roles={[role]}><Notifications/></Guard>}/>
  <Route path={`${base}/profile`} element={<Guard roles={[role]}><Profile/></Guard>}/>
</>;
function App() { return <AppProvider><BrowserRouter><Routes>
  <Route path="/" element={<Home/>}/><Route path="/about" element={<About/>}/><Route path="/how-it-works" element={<How/>}/><Route path="/access" element={<Access/>}/>
  <Route path="/login" element={<Navigate to="/access" replace/>}/><Route path="/register" element={<Navigate to="/access" replace/>}/>
  <Route path="/login/student" element={<Auth role="Student"/>}/><Route path="/register/student" element={<Auth role="Student" register/>}/><Route path="/login/faculty" element={<Auth role="Faculty"/>}/><Route path="/register/faculty" element={<Auth role="Faculty" register/>}/><Route path="/login/admin" element={<Auth role="Admin"/>}/><Route path="/admin-registration" element={<AdminRegistration/>}/>
  {memberRoutes('/student', 'Student')}{memberRoutes('/faculty', 'Faculty')}
  <Route path="/admin" element={<Guard roles={['Admin']}><AdminDashboard/></Guard>}/><Route path="/admin/ocr-results" element={<Guard roles={['Admin']}><AdminOcrResults/></Guard>}/><Route path="/admin/lost-items" element={<Guard roles={['Admin']}><ManageLost/></Guard>}/><Route path="/admin/found-items" element={<Guard roles={['Admin']}><ManageFound/></Guard>}/><Route path="/admin/matches" element={<Guard roles={['Admin']}><AdminMatches/></Guard>}/><Route path="/admin/claims" element={<Guard roles={['Admin']}><ManageClaims/></Guard>}/><Route path="/admin/users" element={<Guard roles={['Admin']}><Users/></Guard>}/>
  <Route path="*" element={<Navigate to="/" replace/>}/>
</Routes></BrowserRouter></AppProvider>; }
export default App;
