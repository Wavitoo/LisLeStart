/**
 * Problèmes d'un fichier importé (#47). Pur : aucune E/S. Une valeur du fichier n'est gardée que
 * tronquée à 40 caractères, et seulement dans la réponse à l'administrateur : jamais dans les
 * journaux ni dans l'audit.
 */
import type { ImportIssue, ImportIssueCode } from "@lislestart/shared";

/** Longueur maximale d'une valeur recopiée dans un problème. */
export const ISSUE_VALUE_MAX = 40;

/** Valeur tronquée à 40 caractères (points de code), caractères invisibles rendus visibles. */
export function issueValue(value: string): string {
  const visible = value.replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === "\n" ? "↵" : `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
  const points = [...visible];
  return points.length > ISSUE_VALUE_MAX
    ? `${points.slice(0, ISSUE_VALUE_MAX - 1).join("")}…`
    : visible;
}

export interface IssueAt {
  line?: number | null;
  path?: string | null;
  column?: string | null;
  value?: string;
}

export function issue(
  severity: ImportIssue["severity"],
  code: ImportIssueCode,
  message: string,
  at: IssueAt = {},
): ImportIssue {
  return {
    severity,
    line: at.line ?? null,
    path: at.path ?? null,
    column: at.column ?? null,
    code,
    message,
    ...(at.value === undefined ? {} : { value: issueValue(at.value) }),
  };
}

export const error = (code: ImportIssueCode, message: string, at?: IssueAt) =>
  issue("error", code, message, at);

export const warning = (code: ImportIssueCode, message: string, at?: IssueAt) =>
  issue("warning", code, message, at);

/**
 * Erreur qui arrête l'analyse du fichier entier (structure illisible, limite dépassée). `status` :
 * code HTTP à renvoyer (400, 413 ou 415).
 */
export class FileRejectedError extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    readonly issues: ImportIssue[],
  ) {
    super(issues[0]?.message ?? "Fichier refusé.");
    this.name = "FileRejectedError";
  }
}

export const rejectFile = (
  status: 400 | 413 | 415,
  code: ImportIssueCode,
  message: string,
  at?: IssueAt,
): never => {
  throw new FileRejectedError(status, [error(code, message, at)]);
};
