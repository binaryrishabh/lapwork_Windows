import { GATE_SUBJECTS, type GateSubject } from '../types/study';

const GENERAL_SUBJECT: GateSubject =
  GATE_SUBJECTS[GATE_SUBJECTS.length - 1];

export function getSubjectMeta(codeOrLabel?: string | null): GateSubject {
  if (!codeOrLabel) return GENERAL_SUBJECT;
  const normalized = codeOrLabel.trim().toLowerCase();
  return (
    GATE_SUBJECTS.find(
      (s) =>
        s.code.toLowerCase() === normalized ||
        s.label.toLowerCase() === normalized,
    ) ?? GENERAL_SUBJECT
  );
}
