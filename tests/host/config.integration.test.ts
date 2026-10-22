import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadProfile } from '../../src/host/config.js';
import { createTemporaryDirectory } from '../support/temporary-directory.js';

/** 把人设文件写进临时目录，返回路径。 */
function profileFile(content: string): string {
    const path = join(createTemporaryDirectory('core-profile-'), 'profile.yaml');
    writeFileSync(path, content);
    return path;
}

describe('core profile', () => {
    it('resolves who is speaking on the web page from the people list', () => {
        const path = profileFile(`
name: 祥子
people:
  - id: a
    name: 阿明
    notes: 喜欢简短的回答。
  - id: b
    name: 小红
web:
  person: b
`);

        expect(loadProfile(path)).toEqual({
            profile: { name: '祥子', persona: '', timezone: 'Asia/Shanghai' },
            webPerson: { id: 'b', name: '小红', notes: '' },
        });
    });

    it('rejects the retired owner section with a pointer to the new format', () => {
        const path = profileFile('owner:\n  name: 主人\n');

        expect(() => loadProfile(path)).toThrow('owner 段已废弃');
    });

    it('rejects a web person missing from the people list', () => {
        const path = profileFile('people:\n  - id: a\n    name: 阿明\nweb:\n  person: z\n');

        expect(() => loadProfile(path)).toThrow('people 里没有编号为 z 的人');
    });
});
