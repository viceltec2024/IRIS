# Iris Security (IRIS) — prototipo en devnet

Token de Solana hecho con **Token-2022** y la extensión de
**transferencias confidenciales**. Es un prototipo: corre en un
validador local o en **devnet**, nunca en mainnet, y no tiene valor real.

> Ya existe en este repo el **IRIS Token** ERC-20 en Base
> (`contracts/IRISToken.sol`, página `/token`). Iris Security es otra
> cosa: un token aparte en Solana, enfocado en privacidad de montos.
> No reemplaza ni toca el contrato de Base.

## Qué protege y qué no

| | |
|---|---|
| ✔ Saldos cifrados | El saldo confidencial de cada cuenta se guarda cifrado con ElGamal (twisted ElGamal sobre ristretto255). Solo el dueño lo descifra con una llave derivada de su keypair. |
| ✔ Montos cifrados | En una transferencia confidencial el monto viaja cifrado. Pruebas de conocimiento cero (igualdad, validez del texto cifrado y rango) demuestran que el monto es válido y que no se gasta más de lo que hay, sin revelarlo. |
| ✔ Suministro fijo | Se emiten 1.000.000.000 IRIS y luego se **revoca la autoridad de emisión**: nadie puede crear más, nunca. |
| ✔ Sin congelamiento | El mint se crea **sin autoridad de congelamiento**: nadie puede congelar cuentas. |
| ✔ Sin llaves maestras | También se revocan la autoridad de la configuración confidencial y la de metadatos. No hay auditor: nadie más puede descifrar montos. |
| ✖ **NO oculta quién envía ni quién recibe** | Las direcciones de origen y destino, y el hecho de que hubo una transferencia, son públicas en la cadena. Esto no es Monero ni Zcash. |
| ✖ Saldo público visible | Los tokens que no se han "depositado" en el saldo confidencial siguen siendo públicos. Depositar y retirar también son visibles (el monto de un depósito o retiro se ve). |
| ✖ Sin billeteras de navegador | Phantom, Solflare o Backpack todavía no generan las pruebas de conocimiento cero de una transferencia confidencial. Por eso la página local usa `spl-token` en tu computadora. |

Límite técnico: cada operación confidencial cifra montos de hasta
48 bits (2^48 unidades mínimas). Con **6 decimales** eso son
~281 millones de IRIS por transferencia; por eso no se usan 9.

## Cómo funciona

1. `create-token --program-2022 --enable-confidential-transfers auto --enable-metadata --decimals 6`
   (sin `--enable-freeze`).
2. Metadatos: nombre `Iris Security`, ticker `IRIS`.
3. Cuentas de prueba `alice` y `bob`; cada una se configura para
   transferencias confidenciales (crea su llave ElGamal).
4. Se emiten 1.000.000.000 IRIS a alice.
5. Se revocan, en orden: autoridad confidencial, metadatos, puntero de
   metadatos y, al final, la de emisión.
6. Alice deposita 10.000 IRIS a su saldo cifrado y aplica el pendiente.
7. Alice manda **1.234,5 IRIS confidenciales** a bob (3 pruebas + la
   transferencia, ~10 transacciones).
8. Bob aplica su pendiente y descifra: ve 1.234,5.
9. Se audita el mint (`display`) y se guarda el estado público.

El código está en:

- `lib/core.mjs` — funciones puras: arma los comandos, valida montos y
  redes (mainnet bloqueada), lee la salida y audita el mint.
- `lib/flow.mjs` — el flujo completo de arriba.
- `lib/ops.mjs` — ver saldo, depositar, recibir, enviar y retirar.
- `lib/runner.mjs` — ejecuta `spl-token` sin shell y guarda las llaves.
- `lib/validator.mjs` — validador local con los programas de devnet.
- `scripts/crear-token.mjs` — CLI del flujo.
- `web/` — página local (solo 127.0.0.1).

## Requisitos

```bash
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
solana --version   # probado con 4.4.2
spl-token --version # probado con 5.7.1
```

## Uso

### Local (recomendado, no necesita SOL de nadie)

```bash
npm run iris-security:crear          # arranca el validador, crea IRIS y transfiere
npm run iris-security:validador      # deja el validador corriendo (conserva el token)
npm run iris-security:web            # http://127.0.0.1:8799
```

El `solana-test-validator` trae un Token-2022 viejo y no trae el
programa *record* que usa `spl-token` para la prueba de rango. La
primera vez se copian ambos desde devnet a
`~/.iris-security/programas/` y se cargan en el validador local, así
que local y devnet corren el mismo código.

Nota: `solana-test-validator` no tiene opción para limitar el RPC a
`127.0.0.1`; el puerto 18899 escucha en todas las interfaces. Es un
validador de prueba sin valor, pero no lo corras en una red que no
controles.

### Devnet

```bash
npm run iris-security:crear:devnet
```

El faucet por RPC de devnet (`solana airdrop`) está cerrado. Si falla,
el comando imprime la dirección de la autoridad: cárgale ~0,2 SOL de
prueba en <https://faucet.solana.com> y vuelve a correrlo. Una corrida
completa gasta ~0,03 SOL de prueba. Alice y bob no necesitan SOL.

Para usar la página con devnet: `IRIS_SECURITY_RED=devnet npm run iris-security:web`.

## Seguridad de las llaves (el repo es público)

- Las llaves de prueba viven en `~/.iris-security/<red>/` con permisos
  `600` (carpeta `700`). El código se niega a guardarlas dentro del repo.
- `estado.json` solo guarda datos públicos: direcciones y firmas.
- La página nunca devuelve llaves ni rutas; los errores pasan por
  `redact()`.
- `.gitignore` ignora `.iris-security/`, `*keypair*.json` e `id.json`.
- La página escucha solo en `127.0.0.1`, rechaza POST de otros orígenes
  y no usa los puertos 8787, 8788 ni 8765.

## Pruebas

```bash
npm run iris-security:test          # unitarias (también corren en CI)
npm run iris-security:integracion   # real, contra solana-test-validator
```

La de integración crea el token en un validador local, revisa que el
mint no tenga ninguna autoridad, que el monto no aparezca en claro en la
transacción, que bob descifre 1.234,5, que una nueva emisión falle y que
las llaves queden con permisos 600. Se salta sola si no hay Solana CLI.
