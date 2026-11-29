import type { TFunction } from "i18next";

export interface StorageErrorContext {
  file?: File | null;
  bucket?: string;
  maxMb?: number;
}

/**
 * Formats Supabase Storage upload errors into clear, localized, actionable messages
 * covering Nginx limits/CORS, bucket size limits, MIME restrictions, permissions,
 * missing buckets, timeouts, and generic server errors.
 */
export function formatStorageUploadError(
  error: any,
  t: TFunction,
  context: StorageErrorContext = {}
): string {
  const { file, bucket = "chat-attachments" } = context;

  const rawStatus = error?.status ?? error?.statusCode ?? error?.originalError?.status;
  const status = rawStatus !== undefined && rawStatus !== null ? Number(rawStatus) : NaN;
  const rawMsg = String(
    error?.message ||
      error?.error_description ||
      error?.error ||
      error?.originalError?.message ||
      ""
  ).trim();
  const lowerMsg = rawMsg.toLowerCase();

  const fileSizeMb = file ? (file.size / (1024 * 1024)).toFixed(1) : null;
  const fileType =
    file?.type ||
    (file?.name?.includes(".") ? `.${file.name.split(".").pop()}` : "") ||
    t("errors.uploadUnknownType", "inconnu");

  // 1. Timeout / Gateway errors
  if (
    status === 408 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lowerMsg.includes("timeout") ||
    lowerMsg.includes("timed out") ||
    lowerMsg.includes("gateway")
  ) {
    return t("errors.uploadTimeoutOrUnavailable", {
      status: Number.isNaN(status) ? "504" : String(status),
      size: fileSizeMb || "?",
      defaultValue:
        "Le serveur de stockage a mis trop de temps à répondre ou est indisponible (HTTP {{status}}).",
    });
  }

  // 2. Network / CORS / Nginx 413 without CORS headers
  const isNetworkFailure =
    lowerMsg.includes("failed to fetch") ||
    lowerMsg.includes("networkerror") ||
    lowerMsg.includes("load failed") ||
    lowerMsg.includes("network request failed") ||
    lowerMsg.includes("err_connection");

  if (isNetworkFailure) {
    if (file && file.size >= 1024 * 1024) {
      return t("errors.uploadNetworkSizeOrCors", {
        size: fileSizeMb,
        defaultValue:
          "Envoi bloqué par le serveur pour ce fichier ({{size}} Mo). Vérifiez client_max_body_size sur le vhost Nginx de Supabase (bloc HTTPS 443), les timeouts proxy ou les en-têtes CORS.",
      });
    }
    return t("errors.uploadNetworkError", {
      defaultValue:
        "Impossible de joindre le serveur de stockage (erreur réseau, CORS ou service Supabase Storage arrêté).",
    });
  }

  // 3. Explicit HTTP 413 / File size limit on Storage or Bucket
  if (
    status === 413 ||
    lowerMsg.includes("payload too large") ||
    lowerMsg.includes("entity too large") ||
    lowerMsg.includes("maximum allowed size") ||
    lowerMsg.includes("file size limit") ||
    lowerMsg.includes("too large")
  ) {
    return t("errors.uploadServerSizeLimit", {
      size: fileSizeMb || "?",
      defaultValue:
        "Le fichier ({{size}} Mo) dépasse la limite de taille autorisée par le serveur Supabase Storage ou le bucket.",
    });
  }

  // 4. Unsupported MIME type / Bucket format restriction
  if (
    status === 415 ||
    lowerMsg.includes("mime type") ||
    lowerMsg.includes("invalidmimetype") ||
    lowerMsg.includes("not supported") ||
    lowerMsg.includes("unsupported media")
  ) {
    return t("errors.uploadUnsupportedMime", {
      type: fileType,
      bucket,
      defaultValue:
        "Le format du fichier ({{type}}) n'est pas autorisé par la configuration du bucket \"{{bucket}}\".",
    });
  }

  // 5. Missing bucket
  if (
    status === 404 ||
    lowerMsg.includes("bucket not found") ||
    (lowerMsg.includes("not found") && lowerMsg.includes("bucket"))
  ) {
    return t("errors.uploadBucketNotFound", {
      bucket,
      defaultValue:
        "Le bucket de stockage \"{{bucket}}\" est introuvable sur l'instance Supabase.",
    });
  }

  // 6. Auth / Permissions / RLS
  if (
    status === 401 ||
    status === 403 ||
    lowerMsg.includes("unauthorized") ||
    lowerMsg.includes("row-level security") ||
    lowerMsg.includes("permission") ||
    lowerMsg.includes("jwt")
  ) {
    return t("errors.uploadPermissionDenied", {
      defaultValue:
        "Permission refusée ou session expirée lors de l'envoi. Essayez de vous reconnecter ou vérifiez les règles RLS du bucket.",
    });
  }

  // 7. Duplicate resource
  if (
    status === 409 ||
    lowerMsg.includes("already exists") ||
    lowerMsg.includes("duplicate")
  ) {
    return t("errors.uploadConflict", {
      defaultValue: "Un fichier portant ce nom existe déjà sur le serveur.",
    });
  }

  // 8. Generic server error with real details
  const detailParts: string[] = [];
  if (!Number.isNaN(status)) detailParts.push(`HTTP ${status}`);
  if (rawMsg) detailParts.push(rawMsg);

  return t("errors.uploadGenericDetail", {
    detail: detailParts.join(" — ") || t("common.errorOccurred", "Erreur inconnue"),
    defaultValue: "Échec de l'envoi du fichier : {{detail}}",
  });
}
