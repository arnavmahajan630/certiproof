import { NavLink, Route, Routes, Navigate } from "react-router-dom";
import Teacher from "./views/Teacher.jsx";
import Student from "./views/Student.jsx";
import Auditor from "./views/Auditor.jsx";

export default function App() {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◆</span> CertiProof
        </div>
        <nav>
          <NavLink to="/teacher" className={({ isActive }) => (isActive ? "active" : "")}>
            Teacher
          </NavLink>
          <NavLink to="/student" className={({ isActive }) => (isActive ? "active" : "")}>
            Student
          </NavLink>
          <NavLink to="/auditor" className={({ isActive }) => (isActive ? "active" : "")}>
            Auditor
          </NavLink>
        </nav>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to="/teacher" replace />} />
          <Route path="/teacher" element={<Teacher />} />
          <Route path="/student" element={<Student />} />
          <Route path="/auditor" element={<Auditor />} />
        </Routes>
      </main>
    </div>
  );
}
