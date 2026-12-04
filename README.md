# Endringsradar

Lokal oversikt over API-kontrakter, endringer og manuelt registrerte konsumenter.

## Start

1. Installer Node.js 20 eller nyere.
2. Kjør `npm install` i denne mappen.
3. Kjør `npm start`.
4. Åpne `http://localhost:4175`.

Appen lytter på alle nettverksgrensesnitt. For å bruke den fra mobil eller TV på samme nettverk åpner du `http://<maskinens-lokale-IP>:4175`.

## Arbeidsflyt

1. Registrer API, eierteam og eventuell repo-lenke.
2. Importer første OpenAPI 3.x-kontrakt i JSON, YAML eller YML som baseline.
3. Koble til andre registrerte tjenester som konsumenter.
4. Valgfritt: åpne API-innstillinger og legg inn en direkte URL til OpenAPI JSON/YAML eller en Swagger UI-side. Radaren henter kontrakten når du lagrer URL-en, lar deg sjekke manuelt og sjekker automatisk hvert 15. minutt.
5. Importer senere kontrakter for å få en rapport med mulige brudd, tillegg og punkter til manuell vurdering.

Data lagres i `data/radar.json` på maskinen som kjører appen. Mappen er gitignorert. Fjern et API fra kortet for å slette API-et, kontraktene og rapportene det eier.

## Avgrensninger

- Konsumentkoblinger er manuelle. Appen skanner ikke repoer eller organisasjonens trafikk.
- URL-kilder må være tilgjengelige fra maskinen som kjører appen uten innlogging. Private Azure DevOps-lenker som krever organisasjonspålogging støttes ikke ennå; bruk en tilgjengelig OpenAPI-URL eller importer filen manuelt.
- Importen leser OpenAPI 3.x og henter ikke eksterne `$ref`-referanser over nett. Slike referanser merkes for manuell vurdering.
- Skjemadifferanser er heuristikker. Rapporten peker på endringer som bør vurderes; den beviser ikke at en klient faktisk brekker.
- Ikke legg inn hemmeligheter eller personopplysninger i kontrakter eller tjenestemetadata.
