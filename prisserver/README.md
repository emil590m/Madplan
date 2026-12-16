# Prisopslag til madplan-appen

## Konklusion
Den bedste kilde er **Tjeks tilbudssøgning** (firmaet bag eTilbudsavis). Den dækker næsten alle danske kæder (Netto, Rema 1000, Lidl, Føtex, Bilka, Coop 365, Kvickly, Meny, Spar, Lidl osv.), kan søge på varenavn og filtrere på position, og den svarer i dag uden API-nøgle.

Afprøvet 5/12-2026 med rigtige opslag (København, 20 km):
- "laks": Rema 1000 laksefileter 39 kr (6/12–12/12), Netto koldrøget laks 55 kr, Lidl hel laksefilet 74,95 kr
- "hakket oksekød": Netto 35 kr, Lidl Madværket 350 g 25 kr, Lidl Danish Crown 400 g 29,95 kr (74,88 kr/kg)

Svarene har pris, førpris, pakkestørrelse og enhed, gyldighedsperiode, kæde og billede.

## Er det lovligt og gratis?
- **Gratis:** ja, i praksis. Ingen nøgle eller betaling kræves i dag.
- **Officielt tilladt:** nej, ikke formelt. Tjeks vilkår (tjek.com/terms) er skrevet til betalende erhvervskunder og siger, at indhold ikke må hentes systematisk eller genbruges af tredjepart uden skriftlig aftale. En officiel nøgle får man kun som erhvervskunde.
- **Min vurdering (gæt, ikke juridisk rådgivning):** Til en privat app med en enkelt bruger, få opslag og cache er risikoen lille. Men Tjek kan når som helst lukke adgangen. Skal appen deles med andre eller udgives, bør man skrive til Tjek og bede om tilladelse.

## Andre kilder jeg har undersøgt
| Kilde | Hvad den giver | Vurdering |
|---|---|---|
| Salling Group API (developer.sallinggroup.com) | Officiel og gratis med konto. *Anti Food Waste*: nedsatte varer med kort holdbarhed i Netto, Føtex, Bilka. *Product Suggestions*: Bilka ToGo-varer med normalpris (10.000 kald/md). | Lovlig og god som supplement (normalpriser fra Bilka, madspild-tilbud), men ingen ugentlige tilbudsaviser og kun Salling-kæder. |
| Tjek med officiel nøgle | Samme data, lovligt | Kræver erhvervsaftale med Tjek. |
| Scrapere (Apify m.fl.) | Webshop-priser fra enkelte kæder | Koster penge, skrøbelige og typisk mod butikkernes vilkår. Fravalgt. |

## Sådan virker første version
- `worker.js`: lille server (Cloudflare Worker, gratis). Appen sender indkøbslisten og en omtrentlig position. Serveren slår hver vare op hos Tjek, beholder kun tilbud der gælder nu og som passer på varenavnet, og vælger det billigste tilbud pr. kæde. Svar caches 6 timer. Positionen rundes til ca. 1 km, før den sendes videre.
- `app-integration.js`: kode til appen. Henter priser når fanen "Billigst" åbnes (efter madplanen er lavet) og bruger rigtige tilbud, hvor de findes, ellers appens anslåede normalpris.
- Logikken er testet med testdata formet som Tjeks svar (alle tests bestået). Live-kaldet fra selve serveren er ikke kørt endnu, fordi mit testmiljø ikke må nå Tjek direkte. Datakilden er afprøvet med rigtige opslag gennem en web-fetch.

## Hvorfor en server og ikke direkte fra mobilen
Det er ikke afprøvet, om Tjek tillader kald direkte fra en browser (CORS). En lille server løser det, cacher svarene, så vi laver færre opslag, og gør det nemt at skifte kilde senere.

## Næste skridt
1. Deploy `worker.js` på en gratis Cloudflare-konto (kræver brugerens konto).
2. Sæt `PRICE_API` i `app-integration.js` og byg det ind i appen.
3. Regn om fra pakkestørrelse til den mængde opskriften skal bruge (data findes allerede i svaret).
4. Evt. tilføj Salling-API'et til normalpriser fra Bilka.

## Deling mellem telefoner (husstand)

Samme worker gemmer en delt madplan i en D1-database:

1. Cloudflare-dashboard → Storage & Databases → D1 → Create database, navn `madplan-hus`.
2. Workers & Pages → `madplan-priser` → Settings → Bindings → Add → D1 database, variabelnavn `DB`, vælg `madplan-hus`.
3. Edit code → indsæt `worker.js` → Deploy. Tabellerne oprettes automatisk ved første kald.

Endpoints: `POST /hh` (ny delekode), `POST /hh/<kode>/sync` (send/hent rækker; nyeste ændring vinder pr. række).
