import { Atom, PropertiesOnly } from 'atoms';

export class Post extends Atom<Post> {
  static readonly type = 'post';

  public slug = '';
  public title = '';
  public body = '';
  public author = '';
  public published = false;
  public tags: string[] = [];
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Post>): Post {
    return Object.assign(new Post(), value);
  }
}

export class Comment extends Atom<Comment> {
  static readonly type = 'comment';

  public postId = '';
  public author = '';
  public body = '';
  public createdAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Comment>): Comment {
    return Object.assign(new Comment(), value);
  }
}
