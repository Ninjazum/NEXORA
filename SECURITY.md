# Security

Use GitHub's private vulnerability reporting feature if enabled. Otherwise ask the maintainer for a private channel in a public issue without posting technical details or sensitive information. Include the affected revision, impact and a minimal reproduction with dummy data in the private report.

## Local setup

- Keep the dashboard bound to loopback during setup. Set an owner password before configuring integrations.
- Review environment variables inherited by the process. The application loads dotenv and can use existing provider keys even if the local .env file is absent.
- Treat data, backups, logs, database journals and the master key as private. Keep protected recovery copies separately.
- Use demo accounts and least-privilege tokens. Review outbound actions, plugin permissions and spending limits before enabling them.
- Use the offline HTML demo for a preview without services. The full server can contact third parties.
- If a credential is exposed, revoke it with its provider, replace it and check affected accounts and Git history.

The repository scan catches selected patterns only. Review staged files manually before sharing. No independent security audit is implied.
