import CustomError from '@/classes/CustomError';
import { runPromptWithMcpServer } from '@/mcp-client';
import { NextFunction, Request, Response } from 'express';

const postPrompt = async (
  req: Request<unknown, unknown, { prompt: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Invalid prompt' });
    }

    // Initialize MCP client
    const answer = await runPromptWithMcpServer(prompt);

    return res.json(answer);
  } catch (error) {
    next(new CustomError((error as Error).message, 500));
  }
};

export { postPrompt };
