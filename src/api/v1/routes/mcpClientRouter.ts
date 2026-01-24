import express from 'express';
import { callTool } from '../controllers/mcpClientController';

const router = express.Router();

router.route('/').post(callTool);

export default router;
