import { bashTool } from './bash';
import { editTool, globTool, grepTool, readTool, writeTool } from './fs';
import { askUserTool, noteTool, skillTool } from './meta';
import type { Tool } from './types';

export const ALL_TOOLS: Tool[] = [readTool, editTool, writeTool, globTool, grepTool, bashTool, noteTool, skillTool, askUserTool];
export const READ_ONLY_TOOLS: Tool[] = ALL_TOOLS.filter((t) => t.readOnly);
