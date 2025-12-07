// server.js - API SmartQueue RU

const express = require("express");
const cors = require("cors");
const bodyParser = require("body-parser");
const db = require("./db");
const { payload: pixPayload } = require("pix-payload"); // lib p/ gerar copia-e-cola PIX

const app = express();

// Porta dinâmica (Render usa process.env.PORT)
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(bodyParser.json());

/* ============================================================
   CONFIGURAÇÃO PIX
   - Ideal: usar variáveis de ambiente no servidor
   - Localmente, se não tiver env, usa os valores padrão
============================================================ */

const PIX_KEY = process.env.PIX_KEY || "+5541991159514";       // 🔴 Troque por sua chave real
const PIX_RECEIVER_NAME = process.env.PIX_RECEIVER_NAME || "RU UFMG";
const PIX_CITY = process.env.PIX_CITY || "BELO HORIZONTE";     // Cidade (sem acento)

/* ============================================================
   1. CRIAR NOVO TICKET AO ENTRAR NA FILA
   ROTA: POST /api/ticket
   BODY: { nome, categoria, preco, prioridade }
============================================================ */

app.post("/api/ticket", (req, res) => {
    const { nome, categoria, preco, prioridade } = req.body;

    if (!nome || !categoria) {
        return res.status(400).json({ error: "Dados incompletos" });
    }

    const id = "TCK-" + Date.now();

    db.run(
        `INSERT INTO tickets (id, nome, categoria, preco, prioridade, pago, validado)
         VALUES (?, ?, ?, ?, ?, 0, 0)`,
        [id, nome, categoria, preco || 0, prioridade || "Nenhuma"],
        err => {
            if (err) {
                console.error("Erro ao criar ticket:", err);
                return res.status(500).json({ error: "Falha ao criar ticket" });
            }
            res.json({ ticket: id });
        }
    );
});

/* ============================================================
   2. GERAR PAYLOAD PIX (COPIA E COLA)
   ROTA: POST /api/pix
   BODY: { ticket }
   RESPOSTA: { payload, valor, chave }
============================================================ */

app.post("/api/pix", (req, res) => {
    const { ticket } = req.body;

    if (!ticket) {
        return res.status(400).json({ error: "Ticket não informado" });
    }

    db.get(`SELECT * FROM tickets WHERE id = ?`, [ticket], (err, row) => {
        if (err) {
            console.error("Erro ao buscar ticket:", err);
            return res.status(500).json({ error: "Falha ao buscar ticket" });
        }
        if (!row) {
            return res.status(404).json({ error: "Ticket não encontrado" });
        }

        // Valor para este pagamento (aqui fixo 0,01 para testes)
        const valor = 0.01; // se quiser, pode usar row.preco depois

        // 🔹 Sanitiza o TXID: só letras e números, máx. 25 caracteres
        let txid = String(ticket).replace(/[^A-Za-z0-9]/g, ""); // tira hífen, etc.

        if (txid.length === 0) {
            // fallback se por algum motivo ficar vazio
            txid = "T" + Date.now().toString();
        }

        if (txid.length > 25) {
            txid = txid.slice(0, 25);
        }

        try {
            const brcode = pixPayload({
                key: PIX_KEY,                  // chave PIX
                name: PIX_RECEIVER_NAME,       // Nome recebedor
                city: PIX_CITY,                // Cidade (sem acento)
                amount: valor,                 // Número (ex: 0.01)
                transactionId: txid            // txid dentro das regras
            });

            return res.json({
                payload: brcode,
                valor,
                chave: PIX_KEY
            });
        } catch (e) {
            console.error("Erro ao gerar payload PIX:", e);
            return res.status(500).json({ error: "Falha ao gerar PIX" });
        }
    });
});

/* ============================================================
   3. SIMULAR CONFIRMAÇÃO DE PAGAMENTO (MODO TESTE)
   ROTA: POST /api/simular-pago
   BODY: { ticket }
============================================================ */

app.post("/api/simular-pago", (req, res) => {
    const { ticket } = req.body;

    if (!ticket) {
        return res.status(400).json({ error: "Ticket não informado" });
    }

    db.run(
        `UPDATE tickets SET pago = 1 WHERE id = ?`,
        [ticket],
        function (err) {
            if (err) {
                console.error("Erro ao atualizar pagamento:", err);
                return res.status(500).json({ error: "Falha ao marcar pagamento" });
            }
            if (this.changes === 0) {
                return res.status(404).json({ error: "Ticket não encontrado" });
            }
            return res.json({ ok: true });
        }
    );
});

/* ============================================================
   4. CONSULTAR STATUS DO PAGAMENTO
   ROTA: GET /api/status/:ticket
   RESPOSTA: { pago: true/false }
============================================================ */

app.get("/api/status/:ticket", (req, res) => {
    const ticket = req.params.ticket;

    db.get(
        `SELECT pago FROM tickets WHERE id = ?`,
        [ticket],
        (err, row) => {
            if (err) {
                console.error("Erro ao consultar status:", err);
                return res.status(500).json({ pago: false });
            }
            if (!row) {
                return res.json({ pago: false });
            }
            return res.json({ pago: !!row.pago });
        }
    );
});

/* ============================================================
   5. VALIDAR QR DE ENTRADA NO RU (USADO PELO FISCAL)
   ROTA: POST /api/validar
   BODY: { ticket }
   RESPOSTA:
     ok: true/false
     msg: texto
     nome, categoria (em caso de sucesso)
============================================================ */

app.post("/api/validar", (req, res) => {
    console.log("======== NOVA VALIDAÇÃO ========");
    console.log("Body recebido:", req.body);

    const { ticket } = req.body;
    console.log("Ticket recebido:", ticket);

    if (!ticket) {
        return res.json({ ok: false, msg: "Ticket não enviado." });
    }

    db.get(
        `SELECT nome, categoria, pago, validado
         FROM tickets WHERE id = ?`,
        [ticket],
        (err, row) => {
            if (err) {
                console.error("Erro ao validar ticket:", err);
                return res.json({ ok: false, msg: "Erro ao validar." });
            }

            console.log("Registro encontrado:", row);

            if (!row) {
                return res.json({ ok: false, msg: "Ticket inexistente." });
            }

            console.log("Status pago:", row.pago, "Status validado:", row.validado);

            if (!row.pago) {
                return res.json({ ok: false, msg: "Pagamento pendente!" });
            }

            if (row.validado) {
                return res.json({ ok: false, msg: "QR-CODE já utilizado!" });
            }

            // marca como usado
            db.run(
                `UPDATE tickets SET validado = 1 WHERE id = ?`,
                [ticket],
                function (err2) {
                    if (err2) {
                        console.error("Erro ao marcar validado:", err2);
                        return res.json({ ok: false, msg: "Erro ao validar." });
                    }

                    return res.json({
                        ok: true,
                        msg: "Entrada liberada!",
                        nome: row.nome,
                        categoria: row.categoria
                    });
                }
            );
        }
    );
});

/* ============================================================
   INICIALIZA SERVIDOR
============================================================ */

app.listen(PORT, () => {
    console.log(`API SmartQueue RU rodando na porta ${PORT}`);
});
