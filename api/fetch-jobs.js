export default async function handler(req, res) {
  // Only allow POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server is missing ANTHROPIC_API_KEY. Set it in Vercel project settings.' });
  }

  const prompt = `Search the web for job postings from the last 24–48 hours for these roles in Islamabad, Rawalpindi, and Lahore, Pakistan:
- Frontend Developer
- Web Developer Internship
- Junior MERN Stack Developer
- Frontend Developer Internship

Return ONLY a valid JSON array (no markdown, no backticks, no explanation) of up to 50 jobs. Each object must have:
- "title": string
- "company": string
- "location": "Islamabad", "Rawalpindi", "Lahore", "Remote", or "Hybrid"
- "level": "Entry", "Mid", "Senior", "Director", "VP", or "C-Suite"
- "experience": string like "Fresh", "1–2 years", "Not specified"
- "date": string like "Today", "Yesterday", "2 days ago"
- "skills": short string of 1–2 key skills e.g. "React, TypeScript" or null
- "url": application URL string or null`;

  // Abort the upstream call if it runs too long, so we always return
  // valid JSON instead of letting Vercel kill the function and serve
  // its own HTML error page.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 8000,
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8 }],
        messages: [{ role: 'user', content: prompt }]
      })
    });

    clearTimeout(timeout);

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: `Anthropic API error (${response.status}): ${errText.slice(0, 500)}` });
    }

    const data = await response.json();

    if (data.stop_reason === 'max_tokens') {
      return res.status(502).json({ error: 'Response was cut off before completion (hit max_tokens). Try again — this is usually transient.' });
    }

    const text = (data.content || [])
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('\n');

    let clean = text.trim().replace(/```json|```/g, '').trim();
    const start = clean.indexOf('[');
    const end = clean.lastIndexOf(']');
    if (start === -1 || end === -1) {
      return res.status(502).json({ error: 'AI response did not contain a valid JSON array', raw: text.slice(0, 1000) });
    }

    let jobs;
    try {
      jobs = JSON.parse(clean.slice(start, end + 1));
    } catch (parseErr) {
      return res.status(502).json({ error: `Could not parse AI response as JSON: ${parseErr.message}`, raw: clean.slice(start, end + 1).slice(0, 1000) });
    }

    if (!Array.isArray(jobs)) {
      return res.status(502).json({ error: 'AI response was valid JSON but not an array' });
    }

    return res.status(200).json({ jobs });
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === 'AbortError') {
      return res.status(504).json({ error: 'The AI search took too long and was cancelled. Please try again.' });
    }
    return res.status(500).json({ error: err.message || 'Unknown server error' });
  }
}