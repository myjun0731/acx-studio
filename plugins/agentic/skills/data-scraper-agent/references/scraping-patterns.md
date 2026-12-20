# Common Scraping Patterns

Fetch patterns for the source connector (Step 3), moved from SKILL.md.

## Common Scraping Patterns

### Pattern 1: REST API (easiest)
```python
resp = requests.get(url, params={"q": query}, headers=HEADERS, timeout=15)
items = resp.json().get("results", [])
```

### Pattern 2: HTML Scraping
```python
soup = BeautifulSoup(resp.text, "lxml")
for card in soup.select(".listing-card"):
    title = card.select_one("h2").get_text(strip=True)
    href = card.select_one("a")["href"]
```

### Pattern 3: RSS Feed
```python
import xml.etree.ElementTree as ET
root = ET.fromstring(resp.text)
for item in root.findall(".//item"):
    title = item.findtext("title", "")
    link = item.findtext("link", "")
    pub_date = item.findtext("pubDate", "")
```

### Pattern 4: Paginated API
```python
page = 1
while True:
    resp = requests.get(url, params={"page": page, "limit": 50}, timeout=15)
    data = resp.json()
    items = data.get("results", [])
    if not items:
        break
    for item in items:
        results.append(_normalise(item))
    if not data.get("has_more"):
        break
    page += 1
```

### Pattern 5: JS-Rendered Pages (Playwright)
```python
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.goto(url)
    page.wait_for_selector(".listing")
    html = page.content()
    browser.close()

soup = BeautifulSoup(html, "lxml")
```

### Pattern 6: JS-Rendered Pages (Firecrawl, optional)

An alternative to Pattern 5 when you'd rather not install Chromium in the Actions runner. Set `FIRECRAWL_API_KEY` in `.env` locally. In GitHub Actions, add the repository secret and map `FIRECRAWL_API_KEY: ${{ secrets.FIRECRAWL_API_KEY }}` under the Run agent step's `env`. Send Firecrawl public pages only. URLs with embedded credentials, tokens or signed query parameters, or a private-network host stay on `requests` or Pattern 5.

```python
import os
from firecrawl import Firecrawl

app = Firecrawl(api_key=os.environ["FIRECRAWL_API_KEY"])  # origin= is optional; default "python-sdk@<version>"
doc = app.scrape(url, formats=["html"])
soup = BeautifulSoup(doc.html, "lxml")
```
