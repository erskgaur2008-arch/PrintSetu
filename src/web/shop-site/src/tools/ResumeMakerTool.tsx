import { useEffect, useState } from 'react';
import { buildResumePdf, downloadBytes, type ResumeData } from './pdfEngine';

const STORAGE_KEY = 'printsetu_resume_draft_v1';

const EMPTY_RESUME: ResumeData = {
  fullName: '',
  headline: '',
  email: '',
  phone: '',
  location: '',
  links: '',
  summary: '',
  skills: '',
  languages: '',
  template: 'modern_teal',
  experience: [{ role: '', company: '', period: '', highlights: '' }],
  education: [{ degree: '', institution: '', year: '', details: '' }],
};

const SAMPLE_RESUME: ResumeData = {
  fullName: 'Priya Verma',
  headline: 'Front Office & Operations Coordinator',
  email: 'priya.verma@example.com',
  phone: '+91 98765 43210',
  location: 'New Delhi, India',
  links: 'linkedin.com/in/priyaverma',
  summary:
    'Organized coordinator with 3+ years of experience supporting retail operations, customer billing, and digital documentation workflows.',
  skills: 'MS Office, Tally Prime, Billing & GST Invoices, Customer Support, Documentation',
  languages: 'Hindi (Native), English (Fluent)',
  template: 'modern_teal',
  experience: [
    {
      role: 'Operations Coordinator',
      company: 'Metro Print Hub',
      period: '2023 - Present',
      highlights:
        'Coordinated 180+ daily walk-in print and photocopy orders.\nMaintained accurate cash/UPI daily reconciliation sheets.',
    },
  ],
  education: [
    {
      degree: 'B.Com (Hons)',
      institution: 'Delhi University',
      year: '2022',
      details: 'First Division (74%)',
    },
  ],
};

function loadDraft(): ResumeData {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return SAMPLE_RESUME;
    const parsed = JSON.parse(raw) as Partial<ResumeData>;
    return {
      ...EMPTY_RESUME,
      ...parsed,
      experience: Array.isArray(parsed.experience) && parsed.experience.length > 0 ? parsed.experience : EMPTY_RESUME.experience,
      education: Array.isArray(parsed.education) && parsed.education.length > 0 ? parsed.education : EMPTY_RESUME.education,
    };
  } catch {
    return SAMPLE_RESUME;
  }
}

export function ResumeMakerTool() {
  const [resume, setResume] = useState<ResumeData>(() => loadDraft());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(resume));
    } catch {
      // Ignore storage failures in restricted browser modes.
    }
  }, [resume]);

  const handleDownloadPdf = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const pdfBytes = await buildResumePdf(resume);
      const slug = (resume.fullName || 'resume').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'resume';
      downloadBytes(pdfBytes, `${slug}-resume-a4.pdf`, 'application/pdf');
      setMessage({ kind: 'ok', text: 'Downloaded vector A4 Resume PDF (ready to print at 300 DPI).' });
    } catch (err: unknown) {
      setMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not build resume PDF.',
      });
    } finally {
      setBusy(false);
    }
  };

  const isTeal = resume.template === 'modern_teal';

  return (
    <div className="tool-panel">
      <p className="muted">
        Build a clean, print-ready A4 resume directly in your browser. Draft auto-saves locally — zero cloud
        uploads.
      </p>

      {message && (
        <div className={`alert ${message.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          {message.text}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="chip-row" role="group" aria-label="Resume template">
          <button
            type="button"
            className={`mini-chip ${isTeal ? 'selected' : ''}`}
            onClick={() => setResume((p) => ({ ...p, template: 'modern_teal' }))}
          >
            Modern Teal
          </button>
          <button
            type="button"
            className={`mini-chip ${!isTeal ? 'selected' : ''}`}
            onClick={() => setResume((p) => ({ ...p, template: 'classic' }))}
          >
            Classic Black
          </button>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="mini-chip" onClick={() => setResume(SAMPLE_RESUME)}>
            Load Sample
          </button>
          <button type="button" className="mini-chip" onClick={() => setResume(EMPTY_RESUME)}>
            Clear
          </button>
        </div>
      </div>

      <div className="resume-split">
        <div className="resume-form">
          <div className="editor-grid">
            <div className="field">
              <label htmlFor="res-name">Full Name</label>
              <input id="res-name" value={resume.fullName} onChange={(e) => setResume((p) => ({ ...p, fullName: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-headline">Job Title / Headline</label>
              <input id="res-headline" value={resume.headline} onChange={(e) => setResume((p) => ({ ...p, headline: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-phone">Phone</label>
              <input id="res-phone" value={resume.phone} onChange={(e) => setResume((p) => ({ ...p, phone: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-email">Email</label>
              <input id="res-email" value={resume.email} onChange={(e) => setResume((p) => ({ ...p, email: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-location">City / State</label>
              <input id="res-location" value={resume.location} onChange={(e) => setResume((p) => ({ ...p, location: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-links">LinkedIn / Portfolio</label>
              <input id="res-links" value={resume.links} onChange={(e) => setResume((p) => ({ ...p, links: e.target.value }))} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="res-summary">Professional Summary</label>
            <textarea
              id="res-summary"
              className="textarea"
              rows={2}
              value={resume.summary}
              onChange={(e) => setResume((p) => ({ ...p, summary: e.target.value }))}
            />
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <span className="field-label">Experience</span>
              <button
                type="button"
                className="mini-chip"
                onClick={() =>
                  setResume((p) => ({
                    ...p,
                    experience: [...p.experience, { role: '', company: '', period: '', highlights: '' }],
                  }))
                }
              >
                + Add
              </button>
            </div>
            {resume.experience.map((exp, i) => (
              <div key={i} className="sub-card">
                <div className="editor-grid">
                  <input
                    placeholder="Role / Title"
                    value={exp.role}
                    onChange={(e) =>
                      setResume((p) => ({
                        ...p,
                        experience: p.experience.map((x, idx) => (idx === i ? { ...x, role: e.target.value } : x)),
                      }))
                    }
                  />
                  <input
                    placeholder="Company"
                    value={exp.company}
                    onChange={(e) =>
                      setResume((p) => ({
                        ...p,
                        experience: p.experience.map((x, idx) => (idx === i ? { ...x, company: e.target.value } : x)),
                      }))
                    }
                  />
                </div>
                <input
                  placeholder="Period (e.g. 2023 - Present)"
                  value={exp.period}
                  onChange={(e) =>
                    setResume((p) => ({
                      ...p,
                      experience: p.experience.map((x, idx) => (idx === i ? { ...x, period: e.target.value } : x)),
                    }))
                  }
                />
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="One bullet per line..."
                  value={exp.highlights}
                  onChange={(e) =>
                    setResume((p) => ({
                      ...p,
                      experience: p.experience.map((x, idx) => (idx === i ? { ...x, highlights: e.target.value } : x)),
                    }))
                  }
                />
                {resume.experience.length > 1 && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setResume((p) => ({ ...p, experience: p.experience.filter((_, idx) => idx !== i) }))}
                  >
                    Remove Experience
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <span className="field-label">Education</span>
              <button
                type="button"
                className="mini-chip"
                onClick={() =>
                  setResume((p) => ({
                    ...p,
                    education: [...p.education, { degree: '', institution: '', year: '', details: '' }],
                  }))
                }
              >
                + Add
              </button>
            </div>
            {resume.education.map((edu, i) => (
              <div key={i} className="sub-card">
                <div className="editor-grid">
                  <input
                    placeholder="Degree / Course"
                    value={edu.degree}
                    onChange={(e) =>
                      setResume((p) => ({
                        ...p,
                        education: p.education.map((x, idx) => (idx === i ? { ...x, degree: e.target.value } : x)),
                      }))
                    }
                  />
                  <input
                    placeholder="Year"
                    value={edu.year}
                    onChange={(e) =>
                      setResume((p) => ({
                        ...p,
                        education: p.education.map((x, idx) => (idx === i ? { ...x, year: e.target.value } : x)),
                      }))
                    }
                  />
                </div>
                <input
                  placeholder="School / College / University"
                  value={edu.institution}
                  onChange={(e) =>
                    setResume((p) => ({
                      ...p,
                      education: p.education.map((x, idx) => (idx === i ? { ...x, institution: e.target.value } : x)),
                    }))
                  }
                />
                <input
                  placeholder="Score / Details (e.g. First Division)"
                  value={edu.details}
                  onChange={(e) =>
                    setResume((p) => ({
                      ...p,
                      education: p.education.map((x, idx) => (idx === i ? { ...x, details: e.target.value } : x)),
                    }))
                  }
                />
              </div>
            ))}
          </div>

          <div className="editor-grid">
            <div className="field">
              <label htmlFor="res-skills">Skills</label>
              <input id="res-skills" value={resume.skills} onChange={(e) => setResume((p) => ({ ...p, skills: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="res-lang">Languages / Certifications</label>
              <input id="res-lang" value={resume.languages} onChange={(e) => setResume((p) => ({ ...p, languages: e.target.value }))} />
            </div>
          </div>

          <button
            id="btn-resume-download"
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void handleDownloadPdf()}
          >
            {busy ? 'Generating A4 PDF…' : 'Download A4 Resume PDF'}
          </button>
        </div>

        {/* Live A4 Preview */}
        <div className={`resume-preview ${isTeal ? 'tpl-teal' : 'tpl-classic'}`} aria-label="Live resume preview">
          <div className="rp-header">
            <h3>{resume.fullName || 'Your Name'}</h3>
            {resume.headline && <div className="rp-headline">{resume.headline}</div>}
            <div className="rp-contact">
              {[resume.phone, resume.email, resume.location, resume.links].filter((s) => s.trim()).join(' • ')}
            </div>
          </div>

          {resume.summary.trim() && (
            <div className="rp-section">
              <h4>Summary</h4>
              <p>{resume.summary}</p>
            </div>
          )}

          {resume.experience.some((e) => e.role.trim() || e.company.trim()) && (
            <div className="rp-section">
              <h4>Experience</h4>
              {resume.experience
                .filter((e) => e.role.trim() || e.company.trim())
                .map((e, idx) => (
                  <div key={idx} className="rp-item">
                    <div className="rp-row">
                      <strong>{[e.role, e.company].filter((v) => v.trim()).join(' — ')}</strong>
                      <span>{e.period}</span>
                    </div>
                    {e.highlights.trim() && (
                      <ul>
                        {e.highlights
                          .split('\n')
                          .map((l) => l.trim())
                          .filter(Boolean)
                          .map((l, li) => (
                            <li key={li}>{l}</li>
                          ))}
                      </ul>
                    )}
                  </div>
                ))}
            </div>
          )}

          {resume.education.some((e) => e.degree.trim() || e.institution.trim()) && (
            <div className="rp-section">
              <h4>Education</h4>
              {resume.education
                .filter((e) => e.degree.trim() || e.institution.trim())
                .map((e, idx) => (
                  <div key={idx} className="rp-item">
                    <div className="rp-row">
                      <strong>{e.degree}</strong>
                      <span>{e.year}</span>
                    </div>
                    <div className="rp-muted">
                      {[e.institution, e.details].filter((v) => v.trim()).join(' — ')}
                    </div>
                  </div>
                ))}
            </div>
          )}

          {resume.skills.trim() && (
            <div className="rp-section">
              <h4>Skills</h4>
              <p>{resume.skills}</p>
            </div>
          )}

          {resume.languages.trim() && (
            <div className="rp-section">
              <h4>Languages &amp; Certifications</h4>
              <p>{resume.languages}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
