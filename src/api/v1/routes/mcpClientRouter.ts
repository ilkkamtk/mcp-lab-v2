import { Router } from 'express';
import { postPrompt } from '../controllers/mcpClientController';

const router = Router();

router.route('/').post(postPrompt);

export default router;
