# AWS / boto3 / S3

Format `[severity][verify] check`. "(inference)" marks items that are reasoned rather than sourced.

- [C][C/B] S3 Block Public Access on; no bucket policy with `"Principal": "*"` or wildcard actions unless intentionally public; ACLs disabled. Tools: Access Analyzer for S3, AWS Config rules; Checkov/Trivy for IaC (inference, not fetched).
- [H][A/B] Use IAM roles for compute, not long-term access keys in code or committed `.env`. Semgrep `python.boto3.security.hardcoded-token`, `p/secrets`.
- [C][A] Presigned URLs are bearer tokens: authorize the user for that exact object before issuing; object keys come from server-generated IDs, not user paths (no `../`, no cross-tenant prefix); expiry in minutes; use a role session so the URL expires with the credential; for uploads, generate the key server-side and constrain size and type (presigned POST conditions, inference).
- [H][A] Least-privilege IAM for the app role (specific bucket/prefix and actions, no `s3:*`/`*`).
- [M][C] Server access logs/CloudTrail data events for sensitive buckets, versioning, TLS-only bucket policy (`aws:SecureTransport`), SSE-S3 or SSE-KMS.
- [M][C] Create buckets in your account-regional namespace; avoid deleting global-namespace buckets whose names can be re-registered.
- [H][A] Uploads: allowlist extension and verify real type, rename server-side, store outside the webroot or on a separate domain, size limits, authz on upload and download, malware scan where available, re-encode images.
