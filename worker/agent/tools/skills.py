"""Small free skills the agent can use without any API key: weather, Wikipedia, currency rates, QR codes, charts and AI pictures."""
from __future__ import annotations

import io
import re
from urllib.parse import quote

import httpx

from .net import wrap_untrusted

UA = {"User-Agent": "AgentOS/1.0 (personal assistant)"}


class SkillError(Exception):
    pass


def _get(url: str, **kw) -> httpx.Response:
    try:
        r = httpx.get(url, timeout=20, headers=UA, follow_redirects=False, **kw)
    except httpx.HTTPError:
        raise SkillError("The free service did not answer. Try again later.")
    if r.status_code >= 400:
        raise SkillError(f"The free service answered with an error ({r.status_code}).")
    return r


WMO = {0: "clear sky", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog", 51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
       61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers", 81: "rain showers", 82: "violent showers",
       95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail"}


def weather(city: str) -> str:
    city = city.strip()[:80]
    if not city:
        raise SkillError("Tell me which city.")
    g = _get("https://geocoding-api.open-meteo.com/v1/search", params={"name": city, "count": 1, "language": "en"}).json().get("results")
    if not g:
        raise SkillError(f"I could not find a place called {city}.")
    p = g[0]
    f = _get("https://api.open-meteo.com/v1/forecast", params={
        "latitude": p["latitude"], "longitude": p["longitude"], "timezone": "auto", "forecast_days": 3,
        "current": "temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code",
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code"}).json()
    c, d = f["current"], f["daily"]
    lines = [f"Weather in {p['name']}, {p.get('country', '')} (Open-Meteo): now {c['temperature_2m']}°C, {WMO.get(c['weather_code'], 'unknown')}, humidity {c['relative_humidity_2m']}%, wind {c['wind_speed_10m']} km/h."]
    for i, day in enumerate(d["time"]):
        lines.append(f"{day}: {d['temperature_2m_min'][i]}–{d['temperature_2m_max'][i]}°C, {WMO.get(d['weather_code'][i], '?')}, rain chance {d['precipitation_probability_max'][i]}%")
    return "\n".join(lines)


def wikipedia(query: str, lang: str = "en") -> str:
    lang = lang if re.fullmatch(r"[a-z]{2,3}", lang or "") else "en"
    q = query.strip()[:120]
    if not q:
        raise SkillError("Tell me what to look up.")
    hit = _get(f"https://{lang}.wikipedia.org/w/api.php", params={"action": "opensearch", "search": q, "limit": 1, "format": "json"}).json()
    if not hit[1]:
        raise SkillError(f"Wikipedia has no page for “{q}”.")
    s = _get(f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{quote(hit[1][0].replace(' ', '_'), safe='')}").json()
    return f"{s.get('title')} (Wikipedia): " + wrap_untrusted(s.get("content_urls", {}).get("desktop", {}).get("page", "wikipedia"), str(s.get("extract", ""))[:2500])


def currency(amount, frm: str, to: str) -> str:
    frm, to = str(frm).upper(), str(to).upper()
    if not (re.fullmatch(r"[A-Z]{3}", frm) and re.fullmatch(r"[A-Z]{3}", to)):
        raise SkillError("Use 3-letter currency codes, for example USD and INR.")
    try:
        amt = float(amount)
    except (TypeError, ValueError):
        raise SkillError("The amount must be a number.")
    if not 0 < amt < 1e12:
        raise SkillError("The amount is out of range.")
    try:
        j = _get("https://api.frankfurter.dev/v1/latest", params={"amount": amt, "base": frm, "symbols": to}).json()
    except SkillError:
        j = _get("https://api.frankfurter.app/latest", params={"amount": amt, "from": frm, "to": to}).json()
    return f"{amt:g} {frm} = {j['rates'][to]:g} {to} (European Central Bank rate of {j.get('date')}; real bank rates differ a little)."


def qr_png(text: str) -> bytes:
    import qrcode
    text = text.strip()
    if not text or len(text) > 1000:
        raise SkillError("The QR text must be 1 to 1000 characters.")
    img = qrcode.make(text, box_size=10, border=3)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def chart_png(title: str, kind: str, labels: list, values: list | None = None, series: dict | None = None) -> bytes:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    kind = kind if kind in ("bar", "line", "pie") else "bar"
    if not isinstance(labels, list) or not 1 <= len(labels) <= 60:
        raise SkillError("A chart needs 1 to 60 labels.")
    data = series if isinstance(series, dict) and series else {"": values}
    if kind == "pie":
        data = {"": list(data.values())[0]}
    for name, vals in data.items():
        if not isinstance(vals, list) or len(vals) != len(labels) or not all(isinstance(v, (int, float)) for v in vals):
            raise SkillError("Every series needs one number per label.")
    fig, ax = plt.subplots(figsize=(8, 4.5), dpi=130)
    labels = [str(x)[:24] for x in labels]
    if kind == "pie":
        ax.pie(data[""], labels=labels, autopct="%1.0f%%", startangle=90)
    elif kind == "line":
        for name, vals in data.items():
            ax.plot(labels, vals, marker="o", label=name or None)
    else:
        w = 0.8 / len(data)
        for i, (name, vals) in enumerate(data.items()):
            ax.bar([x + i * w for x in range(len(labels))], vals, w, label=name or None)
        ax.set_xticks([x + 0.4 - w / 2 for x in range(len(labels))], labels)
    ax.set_title(str(title)[:80])
    if len(data) > 1:
        ax.legend()
    if kind != "pie":
        plt.setp(ax.get_xticklabels(), rotation=30 if len(labels) > 6 else 0, ha="right" if len(labels) > 6 else "center")
        ax.grid(alpha=.25)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    return buf.getvalue()


def ai_image(prompt: str, width: int = 1024, height: int = 1024) -> bytes:
    """Free text-to-image through Pollinations (no key). Quality and availability are the free service's, so failures are reported plainly."""
    prompt = prompt.strip()[:400]
    if len(prompt) < 3:
        raise SkillError("Describe the picture (at least a few words).")
    w, h = max(256, min(1536, int(width))), max(256, min(1536, int(height)))
    try:
        r = httpx.get(f"https://image.pollinations.ai/prompt/{quote(prompt, safe='')}", params={"width": w, "height": h, "nologo": "true"}, timeout=90, headers=UA, follow_redirects=False)
    except httpx.HTTPError:
        raise SkillError("The free picture service did not answer. Try again in a minute.")
    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/") or len(r.content) < 2000:
        raise SkillError(f"The free picture service could not make that picture right now ({r.status_code}).")
    return r.content
