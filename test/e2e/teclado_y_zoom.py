import re
from playwright.sync_api import sync_playwright, expect
import os
BASE=os.environ.get("BASE_URL", "http://localhost:3000")
with sync_playwright() as p:
    b=p.chromium.launch()
    # Teclado (escritorio)
    pg=b.new_page(viewport={"width":1000,"height":900})
    pg.goto(BASE)
    for _ in range(40):
        pg.keyboard.press("Tab")
        lab = pg.evaluate("document.activeElement.getAttribute('aria-label')||''")
        if lab.startswith("Viernes, 4 de diciembre"): break
    pg.keyboard.press("Enter")
    expect(pg.get_by_role("heading", name=re.compile("Horarios del viernes"))).to_be_visible()
    for _ in range(30):
        pg.keyboard.press("Tab")
        if pg.evaluate("document.activeElement.textContent").startswith("15:00"): break
    pg.keyboard.press("Enter")
    for _ in range(30):
        pg.keyboard.press("Tab")
        if pg.evaluate("document.activeElement.textContent").startswith("Seguir"): break
    pg.keyboard.press("Enter")
    expect(pg.get_by_role("heading", name="Indicá el recorrido")).to_be_visible()
    pg.keyboard.press("Tab"); pg.keyboard.press("Tab")
    pg.get_by_role("combobox", name="¿Dónde te buscamos?").focus()
    pg.keyboard.type("cabildo")
    pg.wait_for_selector("#origen-lista li")
    pg.keyboard.press("ArrowDown"); pg.keyboard.press("Enter")
    expect(pg.get_by_text("Av. Cabildo 2000, Belgrano")).to_be_visible()
    pg.get_by_role("combobox", name="¿A dónde vas?").focus()
    pg.keyboard.type("aeroparque")
    pg.wait_for_selector("#destino-lista li")
    pg.keyboard.press("ArrowDown"); pg.keyboard.press("Enter")
    pg.get_by_role("button", name="Calcular el precio").focus(); pg.keyboard.press("Enter")
    expect(pg.get_by_text("Distancia por calles")).to_be_visible()
    print("teclado OK")
    # Texto ampliado al 200% en 360 px
    ctx=b.new_context(viewport={"width":360,"height":740}, is_mobile=True, bypass_csp=True)
    m=ctx.new_page()
    m.goto(BASE)
    m.add_style_tag(content=":root{font-size:225% !important}")
    m.wait_for_timeout(500)
    print("zoom dia scrollWidth", m.evaluate("document.documentElement.scrollWidth"))
    m.screenshot(path=os.environ.get("SHOTS_DIR", "/tmp/") + "20-zoom.png")
    m.goto(BASE+"/?paso=recorrido")
    m.add_style_tag(content=":root{font-size:225% !important}")
    m.wait_for_timeout(500)
    print("zoom paso2 scrollWidth", m.evaluate("document.documentElement.scrollWidth"))
    m.goto(BASE+"/chofer")
    m.add_style_tag(content=":root{font-size:225% !important}")
    m.wait_for_timeout(500)
    print("zoom chofer scrollWidth", m.evaluate("document.documentElement.scrollWidth"))
    b.close()
