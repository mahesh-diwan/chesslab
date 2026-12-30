// src/services/chesscom.js
export async function fetchRecentGames(username, limit = 5) {
  const handle = encodeURIComponent(username.trim().toLowerCase());
  const res = await fetch(
    `https://api.chess.com/pub/player/${handle}/games/archives`
  );
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? `No Chess.com player named "${username.trim()}".`
        : `Chess.com returned ${res.status}.`
    );
  }
  const data = await res.json();
  const archives = data.archives ?? [];
  if (archives.length === 0) {
    throw new Error(`No public games found for "${username.trim()}".`);
  }
  const gamesRes = await fetch(archives[archives.length - 1]);
  if (!gamesRes.ok) {
    throw new Error(`Chess.com returned ${gamesRes.status}.`);
  }
  const gamesData = await gamesRes.json();
  return (gamesData.games ?? []).reverse().slice(0, limit);
}
