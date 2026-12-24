'use client';
export default function ExperiencesError({ reset }: { reset: () => void }) {
  return (
    <section className="card" role="alert">
      <h2>Experiences couldn’t load</h2>
      <p>The selected period is preserved. Try again or check the last refresh.</p>
      <button onClick={reset}>Try again</button>
    </section>
  );
}
