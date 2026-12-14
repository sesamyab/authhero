import { IncognitoDetectionHandler } from "./incognito-handler";

/**
 * Client-side script for the /u2 login pages, served at /widget/client.js.
 *
 * It only detects private browsing and reveals the server-rendered
 * #incognito-warning-container; the login UI itself is the widget.
 */
IncognitoDetectionHandler();
