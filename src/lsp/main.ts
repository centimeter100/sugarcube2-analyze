import { ProposedFeatures, createConnection } from "vscode-languageserver/node";
import { createServer } from "./server.js";

const connection = createConnection(ProposedFeatures.all);
createServer(connection);
connection.listen();
