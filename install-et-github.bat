@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
title SassOmar - Installation et publication GitHub
cd /d "%~dp0"

echo ==========================================================
echo   SASOMAR - preparation du poste vendeur + nouveau depot GitHub
echo ==========================================================
echo   Dossier de travail : %CD%
echo   Ce script verifie les requirements, installe les dependances,
echo   lance les tests, prepare le depot git, puis cree un NOUVEAU
echo   depot GitHub et y pousse le projet apres confirmation.
echo.

:: ----------------------------------------------------------
:: [1/8] Requirements
:: ----------------------------------------------------------
echo [1/8] Verification des requirements ...
echo.

set REQ_FAIL=0

where node >nul 2>nul
if errorlevel 1 goto no_node
node -e "process.exit(parseInt(process.versions.node,10)>=22?0:1)" >nul 2>nul
if errorlevel 1 goto old_node
for /f "delims=" %%v in ('node -v') do set NODEV=%%v
echo   [OK] Node.js !NODEV! - 22 ou plus requis
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
    echo   [INFO] node:sqlite indisponible : la Console utilisera le repli JSON
) else (
    echo   [OK] node:sqlite disponible
)

where npm >nul 2>nul
if errorlevel 1 goto no_npm
for /f "delims=" %%v in ('npm -v') do set NPMV=%%v
echo   [OK] npm !NPMV!

where git >nul 2>nul
if errorlevel 1 goto no_git
for /f "delims=" %%v in ('git --version') do set GITV=%%v
echo   [OK] !GITV!

powershell -NoProfile -Command "exit 0" >nul 2>nul
if errorlevel 1 goto no_ps
echo   [OK] PowerShell accessible - indispensable pour le code machine

where curl >nul 2>nul
if errorlevel 1 goto no_curl
echo   [OK] curl present - necessaire seulement pour la chaine Android
goto check_gh

:no_curl
echo   [INFO] curl absent - la chaine Android ne pourra pas se telecharger
echo          Option : winget install cURL.cURL

:check_gh
where gh >nul 2>nul
if errorlevel 1 goto no_gh
echo   [OK] GitHub CLI presente - creation du nouveau depot automatique possible
goto check_py

:no_gh
echo   [INFO] GitHub CLI absente - le push utilisera l'URL du nouveau depot
echo          Option : winget install GitHub.cli

:check_py
where python >nul 2>nul
if errorlevel 1 goto no_py
echo   [OK] Python present - utile pour regenerer build\icon.ico
goto req_done

:no_py
echo   [INFO] Python absent - normal, sauf pour regenerer les icones .ico
echo          Option : winget install Python.Python.3.12

:req_done
if "!REQ_FAIL!"=="1" (
    echo.
    echo [ERREUR] requirements manquants - corrigez les points ci-dessus puis relancez.
    pause
    exit /b 1
)
echo   Requirements bloquants : OK.
goto deps

:no_node
echo   [MANQUANT] Node.js 22 ou plus est obligatoire.
echo               winget install OpenJS.NodeJS.LTS   ou   https://nodejs.org
set REQ_FAIL=1
goto req_done

:old_node
echo   [MANQUANT] Node.js trop ancien - la version 22 ou plus est requise.
echo               Mettez-le a jour :  winget install OpenJS.NodeJS.LTS
set REQ_FAIL=1
goto req_done

:no_npm
echo   [MANQUANT] npm introuvable - reinstaller Node.js.
set REQ_FAIL=1
goto req_done

:no_git
echo   [MANQUANT] git introuvable -  winget install Git.Git
set REQ_FAIL=1
goto req_done

:no_ps
echo   [MANQUANT] PowerShell inaccessible : la Console ne pourrait pas lire
echo               l'identite de ce PC ni generer les codes machine.
set REQ_FAIL=1
goto check_gh

:: ----------------------------------------------------------
:: [2/8] Dependances du projet
:: ----------------------------------------------------------
:deps
echo.
echo [2/8] npm install - Electron, electron-builder, minifieurs et obfuscateurs ...
call npm install
if errorlevel 1 goto npm_fail
if not exist "node_modules\electron\dist\electron.exe" goto electron_fail
echo   [OK] node_modules en place, Electron installe.

:: ----------------------------------------------------------
:: [3/8] Cle fabricant
:: ----------------------------------------------------------
echo.
echo [3/8] Cle Ed25519 du fabricant - restera hors depot ...
if exist "vendor\vendor-keys.json" goto keys_ok
echo   Creation de la paire. Des maintenant, copiez vendor\vendor-keys.json
echo   sur une cle USB ou un disque chiffre : sans elle, plus d'emission.
node tools\keys.cjs
if errorlevel 1 goto keys_fail
:keys_ok
if not exist "src\shared\vendor-public.json" goto pubkey_fail
echo   [OK] Cles fabricant presentes.
echo   [INFO] Relais : optionnel. Sans vendor\relais.json ni reglages Console,
echo          l'activation a distance et la revocation distante restent inactives.

:: ----------------------------------------------------------
:: [4/8] Auto-tests
:: ----------------------------------------------------------
echo.
echo [4/8] Auto-tests - Console et coquille travaillent dans un dossier jetable
echo       de %%TEMP%% et ne touchent ni a la licence reelle ni au registre vendeur.
choice /c ON /M "Lancer les auto-tests Console, coquille et relais ?"
if errorlevel 2 goto android
call npm run selftest
if errorlevel 1 echo   [ATTENTION] auto-tests Console en echec - lire le resume.
call npm run shell:selftest
if errorlevel 1 echo   [ATTENTION] auto-tests coquille en echec - lire le resume.
call npm run test:relay
if errorlevel 1 echo   [ATTENTION] tests relais/revocation en echec - lire le resume.

:: ----------------------------------------------------------
:: [5/8] Chaine Android
:: ----------------------------------------------------------
:android
echo.
choice /c ON /M "Telecharger la chaine Android - JDK 17, build-tools 34, platform 35, environ 560 Mo ?"
if errorlevel 2 goto gitignore
call npm run android:setup
if errorlevel 1 echo   [ATTENTION] telechargement Android incomplet - relancer : npm run android:setup

:: ----------------------------------------------------------
:: [6/8] .gitignore et index
:: ----------------------------------------------------------
:gitignore
echo.
echo [6/8] Preparation du depot git : fichiers ignores, index, controle des secrets ...
if not exist ".gitignore" goto write_ignore
findstr /i /r /c:"^vendor" .gitignore >nul 2>nul
if errorlevel 1 goto patch_ignore
findstr /i /r /c:"^\.wrangler" .gitignore >nul 2>nul
if errorlevel 1 echo .wrangler/>>.gitignore
findstr /i /r /c:"^node_modules" .gitignore >nul 2>nul
if errorlevel 1 echo node_modules/>>.gitignore
echo   [OK] .gitignore protege vendor\, .wrangler\, node_modules\
goto gitinit

:patch_ignore
echo   .gitignore incomplet : lignes ajoutees.
echo vendor/>>.gitignore
echo .wrangler/>>.gitignore
echo node_modules/>>.gitignore
echo tools/android/>>.gitignore
echo factory/.build/>>.gitignore
echo factory/dist/>>.gitignore
goto gitinit

:write_ignore
echo   .gitignore absent : creation.
(
echo node_modules/
echo vendor/
echo .wrangler/
echo tools/android/
echo factory/.build/
echo factory/dist/
echo dist/
echo dist-keygen/
echo pkg/
echo pkg2/
echo release/
echo shots/
echo *.log
echo *.lnk
echo .scratch*
) > .gitignore

:gitinit
if exist ".git" goto ignore_checks
git init -b main >nul 2>nul
if errorlevel 1 git init
echo   Depot git cree sur la branche main.

:ignore_checks
git check-ignore -q "vendor/vendor-keys.json"
if errorlevel 1 goto not_ignored
git check-ignore -q "vendor/relais.json"
if errorlevel 1 goto not_ignored
git check-ignore -q "vendor/licences.json"
if errorlevel 1 goto not_ignored
git check-ignore -q "relay/.wrangler/tmp"
if errorlevel 1 goto not_ignored
echo   [OK] fichiers sensibles bien ignores : vendor\, relay\.wrangler\

:gitadd
git add -A
for /f %%c in ('git ls-files --cached ^| find /c /v ""') do set FILECOUNT=%%c
echo   Fichiers suivis : !FILECOUNT!

set MISSING=
for %%f in (README.md STRUCTURE-PROJET.md PROMPT-RECREATION.md install-et-github.bat relay\src\worker.js tests\relay-main.test.cjs) do (
    git ls-files --cached --error-unmatch "%%f" >nul 2>nul || set MISSING=!MISSING! %%f
)
if not "!MISSING!"=="" goto missing
echo   [OK] docs, installateur, relais et tests sont suivis.

git ls-files --cached | findstr /i /c:"vendor-keys.json" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:"licences.json" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:"android-keystore" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:"relais.json" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:"tools/android/" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:".wrangler" >nul
if not errorlevel 1 goto secrets
git ls-files --cached | findstr /i /c:"relay_token" >nul
if not errorlevel 1 goto secrets
echo   [OK] rien de sensible dans l'index : cle privee, registre clients, jeton relais, keystore, outils.

:: ----------------------------------------------------------
:: [7/8] Commit
:: ----------------------------------------------------------
:commit_id
git config user.email >nul 2>nul
if errorlevel 1 goto ask_id
goto do_commit

:ask_id
echo.
echo Git a besoin d'une identite pour signer le commit.
set GITNAME=
set /p GITNAME=  Nom affiche, ex. SassOmar :
set GITEMAIL=
set /p GITEMAIL=  Adresse e-mail, ex. vente@sassomar.dz :
git config user.name "!GITNAME!"
git config user.email "!GITEMAIL!"

:do_commit
echo.
echo [7/8] Commit local ...
git diff --cached --quiet >nul 2>nul
if not errorlevel 1 goto commit_note
git commit -m "SassOmar : Console admin, coquille sous licence, usine exe/apk, relais Cloudflare (activation et revocation a distance), docs, tests et installateur" >nul
if errorlevel 1 goto commit_fail
echo   [OK] Commit cree.
goto github

:commit_note
echo   Rien a commiter - l'index est identique au dernier commit.
git status --short
goto github

:commit_fail
echo   [ERREUR] le commit a echoue - voir le message ci-dessus.
pause
exit /b 1

:missing
echo   [ATTENTION] fichiers attendus absents de l'index : !MISSING!
echo             Verifiez leur presence dans %CD% puis relancez ce script.
pause
exit /b 1

:not_ignored
echo   [ERREUR] un fichier sensible ne serait pas ignore - arret avant tout push.
echo            Corrigez .gitignore : vendor/  .wrangler/  node_modules/
pause
exit /b 1

:secrets
echo   [ERREUR] un fichier sensible est suivi par git - arret avant le push.
echo            Le retirer de l'index sans le supprimer du disque :
echo              git rm --cached vendor/vendor-keys.json
echo              git rm --cached vendor/licences.json
echo              git rm --cached vendor/relais.json
echo            puis relancez ce script.
pause
exit /b 1

:: ----------------------------------------------------------
:: [8/8] Publication GitHub dans un NOUVEAU depot
:: ----------------------------------------------------------
:github
echo.
echo [8/8] Publication GitHub dans un NOUVEAU depot
echo   Un depot deja lie (origin) n'est PAS ecrase : il est renomme ancien-origin.
where gh >nul 2>nul
if errorlevel 1 goto github_plain
gh auth status >nul 2>nul
if errorlevel 1 goto gh_login

set REPONAME=
set /p REPONAME=  Nom du NOUVEAU depot a creer, ex. sassomar-v2 :
if "!REPONAME!"=="" goto no_repo_name
choice /c PN /M "Nouveau depot PRIVE (P) ou PUBLIC (N) ?"
if errorlevel 2 goto make_public
set VIS=--private
goto create_repo
:make_public
echo   Rappel : un depot PUBLIC expose le code de protection et le protocole du relais.
echo            Prive recommande.
set VIS=--public
:create_repo
choice /c ON /M "Creer le nouveau depot !REPONAME! !VIS! et pousser maintenant ?"
if errorlevel 2 goto skip_push
git remote remove ancien-origin >nul 2>nul
git remote get-url origin >nul 2>nul
if not errorlevel 1 git remote rename origin ancien-origin >nul 2>nul
git branch -M main
echo   Creation et push vers https://github.com/.../!REPONAME! avec !VIS! ...
gh repo create "!REPONAME!" !VIS! --source . --remote origin --push
if errorlevel 1 goto push_fail
echo   [OK] Nouveau depot cree et pousse.
goto done

:gh_login
echo   GitHub CLI non connectee. Connectez-la :  gh auth login
goto github_plain

:github_plain
echo.
echo   1) Creez un NOUVEAU depot VIDE sur https://github.com/new - type Prive,
echo      nom different de l'ancien depot, sans README, sans licence, sans .gitignore.
echo   2) Collez son URL ci-dessous : le projet y sera pousse.
set REPOURL=
set /p REPOURL=  URL du nouveau depot, ex. https://github.com/utilisateur/sassomar-v2.git :
if "!REPOURL!"=="" goto skip_push
echo.
echo   Fichiers encore visibles contenant vendor, keystore ou wrangler - la liste doit etre vide :
git ls-files --cached | findstr /i /c:"vendor" /c:"keystore" /c:"wrangler"
choice /c ON /M "Pousser maintenant vers ce nouveau depot ?"
if errorlevel 2 goto skip_push
git remote remove ancien-origin >nul 2>nul
git remote get-url origin >nul 2>nul
if not errorlevel 1 git remote rename origin ancien-origin >nul 2>nul
git remote add origin "!REPOURL!"
git branch -M main
git push -u origin main
if errorlevel 1 goto push_fail
echo   [OK] Pousse sur !REPOURL!
goto done

:skip_push
echo   [SKIP] Poussee annulee. Le commit est pret ici. Plus tard :
echo          git remote add origin ^<URL-du-nouveau-depot^>
echo          git push -u origin main
goto done

:no_repo_name
echo   [ERREUR] nom de depot vide.
pause
exit /b 1

:push_fail
echo   [ERREUR] la poussee a echoue. Causes frequentes : identifiants GitHub,
echo            nom de depot deja pris, reseau bloque. Le travail local est preserve.
echo            Corrigez puis relancez : git push -u origin main
pause
exit /b 1

:npm_fail
echo   [ERREUR] npm install a echoue - voir le message ci-dessus - reseau, proxy, antivirus.
pause
exit /b 1

:electron_fail
echo   [ERREUR] node_modules\electron\dist\electron.exe absent - le telechargement
echo            d'Electron a echoue. Relancez npm install en autorisant l'antivirus.
pause
exit /b 1

:keys_fail
echo   [ERREUR] node tools\keys.cjs a echoue.
pause
exit /b 1

:pubkey_fail
echo   [ERREUR] src\shared\vendor-public.json absent - lancez : npm run keys:init
pause
exit /b 1

:done
echo.
echo ==========================================================
echo   TERMINE
echo     - Ne perdez jamais vendor\vendor-keys.json : sans elle, aucune cle
echo       ne sera valable pour les versions deja livrees. Copie chiffree exigee.
echo     - vendor\licences.json contient noms et telephones de vos clients et
echo       vendor\relais.json le jeton admin du relais : ces fichiers restent
echo       sur ce PC, ils ne vont pas sur GitHub.
echo     - Console :  npm start   - ou le raccourci "SassOmar Console" du Bureau
echo     - Usine CLI : npm run build:app -- --input "C:\chemin\du\saas" --name "Caisse"
echo     - Console emballee : npm run dist
echo       puis release\SassOmar-Setup-1.0.0.exe et SassOmar-Portable-1.0.0.exe
echo     - Relais : voir relay\README.md  -  tests : npm run test:relay
echo ==========================================================
pause
endlocal
