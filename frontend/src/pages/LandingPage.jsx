const ROLES = [
  {
    id: "student",
    icon: "🧑‍🎓",
    title: "Student",
    description: "Look up your score, download the scorecard, or verify a printed QR",
  },
  {
    id: "teacher",
    icon: "👩‍🏫",
    title: "Teacher",
    description: "Certify a rubric, grade submissions, review evaluations",
  },
  {
    id: "auditor",
    icon: "🔍",
    title: "Auditor",
    description: "Independently verify any evaluation's proof and audit trail",
  },
];

export default function LandingPage({ onSelectRole }) {
  return (
    <div className="landing">
      <h1>CertiProof</h1>
      <p className="subtitle">
        Proof that an AI-graded exam score came from the certified scoring head, on the exact answer,
        using the exact five-mark rubric — checkable by anyone from public data.
      </p>

      <div className="role-grid">
        {ROLES.map((role) => (
          <div key={role.id} className="role-card" onClick={() => onSelectRole(role.id)}>
            <div className="role-icon">{role.icon}</div>
            <h3>{role.title}</h3>
            <p>{role.description}</p>
          </div>
        ))}
      </div>

      <p className="landing-footnote">
        A real zero-knowledge proof (EZKL/Halo2) attests that a fixed five-mark scoring graph was applied
        to MiniLM embeddings of the answer and rubric, producing five earned/not-earned bits and their sum.
        An independent, timestamped witness hash binds that grade result before proving starts. Tamper with
        the model, score, proof, answer, or audit record and one of the checks catches it. The proof does
        not hide answer embeddings (they are public circuit inputs), and it does not prove OCR or transcript
        accuracy.
      </p>
    </div>
  );
}
