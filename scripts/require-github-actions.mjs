// npm publish runs only inside the GitHub Actions workflow, which attaches npm provenance (n8n requires it).
if (process.env.GITHUB_ACTIONS !== 'true') {
	console.error(
		'Publish by pushing a version tag: .github/workflows/publish.yml publishes with provenance. A local npm publish would not.',
	);
	process.exit(1);
}
